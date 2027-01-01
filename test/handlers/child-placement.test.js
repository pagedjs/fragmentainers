import { test, expect } from "../browser-fixture.js";

const TEXT = "aaaa bbbb cccc dddd eeee ffff";
const STYLES = "body { margin: 0 } p, div { margin: 0; font: 10px/20px monospace }";

/**
 * Lay out `html` with a `layoutNode()` that is given the engine's classes, and
 * read back the boxes that match `selector` on each page.
 */
async function layOut(page, { html, css = "", height = 400, selector, viaTree = false }, layoutNode) {
	return page.evaluate(
		async ({ html, css, height, selector, viaTree, source }) => {
			const engine = { ...await import("/src/index.js"), ...await import("/src/fragmentation.js"), ...await import("/src/layout.js") };
			const { Compositor, Fragmenter, LayoutHandler } = engine;
			const run = new Function(`return ${source}`)();
			class Handler extends LayoutHandler {
				layoutNode(input) {
					return run(input, engine);
				}
			}
			const styles = new CSSStyleSheet();
			styles.replaceSync(css);
			const template = document.createElement("template");
			template.innerHTML = html;
			const size = css.includes("@page") ? {} : { width: 300, height };
			const flow = new Fragmenter(template.content, { ...size, styles, handlers: [Handler] });
			let pages = [...flow];
			if (viaTree) {
				const tree = JSON.parse(JSON.stringify(flow.flow()));
				const source = flow.contentRoot;
				flow.destroy();
				const compositor = new Compositor(source, tree, { styles });
				pages = compositor.fragmentainers.map((record) => compositor.compose(record));
			}
			const boxes = pages.map((el) => {
				document.body.append(el);
				const origin = el.getBoundingClientRect();
				return [...el.querySelectorAll(selector)].map((box) => {
					const rect = box.getBoundingClientRect();
					const text = box.textContent.replace(/\s+/g, " ").trim();
					return [rect.left - origin.left, rect.top - origin.top, rect.width, rect.height, text];
				});
			});
			for (const el of pages) el.remove();
			flow.destroy();
			return boxes;
		},
		{ html, css: `${STYLES} ${css}`, height, selector, viaTree, source: layoutNode.toString() },
	);
}

test.describe("fixedInlineSize", () => {
	test("boxes measured at a width wrap to it, and share a browser layout", async ({ page }) => {
		const client = await page.context().newCDPSession(page);
		await client.send("Performance.enable");
		const layoutCount = async () => {
			const { metrics } = await client.send("Performance.getMetrics");
			return metrics.find(({ name }) => name === "LayoutCount").value;
		};
		const run = async (count) => {
			const before = await layoutCount();
			const sizes = await page.evaluate(async ({ count, TEXT, STYLES }) => {
				const { ConstraintSpace, Fragmenter, LayoutHandler } = await import("/src/index.js");
				let sizes;
				class Measure extends LayoutHandler {
					*layoutNode({ node, constraintSpace }) {
						if (node.element?.id !== "box") return;
						const space = new ConstraintSpace({ ...constraintSpace, fixedInlineSize: 60 });
						const fragments = yield node.children.map((child) => child.layoutNextFragment(space));
						sizes = fragments.map(({ inlineSize, blockSize }) => [inlineSize, blockSize]);
					}
				}
				const styles = new CSSStyleSheet();
				styles.replaceSync(STYLES);
				const template = document.createElement("template");
				template.innerHTML = `<div id="box">${`<p>${TEXT}</p>`.repeat(count)}</div>`;
				const flow = new Fragmenter(template.content, { width: 300, height: 5000, styles, handlers: [Measure] });
				flow.flow();
				flow.destroy();
				return sizes;
			}, { count, TEXT, STYLES });
			return { sizes, layouts: (await layoutCount()) - before };
		};
		const { sizes, layouts } = await run(30);
		// Two words fit on a line.
		expect(sizes).toEqual(Array(30).fill([60, 60]));
		// One at a time, each box would need a layout of its own.
		expect(layouts).toBeLessThan(10);
	});

	test("the size includes padding and borders and wins over the box's own", async ({ page }) => {
		const [[box]] = await layOut(page, {
			html: `<p>${TEXT}</p>`,
			css: "p { padding: 0 5px; border: 1px solid; width: 200px; min-width: 150px }",
			selector: "p",
		}, function* ({ node, constraintSpace, layout }, { ConstraintSpace }) {
			if (node.element?.localName !== "p") return;
			return yield layout({ constraintSpace: new ConstraintSpace({ ...constraintSpace, fixedInlineSize: 100 }) });
		});
		expect(box[2]).toBe(100);
	});

	test("a box keeps the size in the fragmentainers it continues in", async ({ page }) => {
		const pages = await layOut(page, {
			html: `<p>${TEXT} ${TEXT.toUpperCase()}</p><div>after</div>`,
			css: "p { orphans: 1; widows: 1 }",
			height: 60,
			selector: "p, div",
		}, function* ({ node, constraintSpace, layout }, { ConstraintSpace }) {
			if (node.element?.localName !== "p") return;
			return yield layout({ constraintSpace: new ConstraintSpace({ ...constraintSpace, fixedInlineSize: 65 }) });
		});
		const parts = pages.flat().filter(([, , , , text]) => text !== "after");
		expect(parts.length).toBeGreaterThan(1);
		expect(parts.map(([, , width]) => width)).toEqual(parts.map(() => 65));
		expect(parts.map(([, , , , text]) => text).join(" ")).toBe(`${TEXT} ${TEXT.toUpperCase()}`);
		// A page holds three lines, and the clones wrap as the measured box did.
		expect(parts.slice(0, -1).map(([, , , height]) => height)).toEqual(parts.slice(1).map(() => 60));
		expect(pages.flat().at(-1)).toEqual([0, parts.at(-1)[3] % 60, 300, 20, "after"]);
	});

	test("of several sizes tried, the returned one is used", async ({ page }) => {
		const [[first, second]] = await layOut(page, {
			html: `<p>${TEXT}</p><p>${TEXT}</p>`,
			selector: "p",
		}, function* ({ node, constraintSpace }, { ConstraintSpace }) {
			if (node.element?.localName !== "p") return;
			const at = (fixedInlineSize) =>
				node.layoutNextFragment(new ConstraintSpace({ ...constraintSpace, fixedInlineSize }));
			const [, chosen] = yield [at(40), at(100), at(65)];
			if (node.element.nextElementSibling) return { fragment: chosen };
		});
		expect(first[2]).toBe(100);
		expect(second).toEqual([0, first[3], 300, 20, TEXT]);
	});
});

test("a returned fragment keeps its break token until the handler clears it", async ({ page }) => {
	const pages = await layOut(page, {
		html: "<section><p>a</p><p>b</p><p>c</p></section><p>after</p>",
		height: 20,
		selector: "p",
	}, function* ({ node, constraintSpace, breakToken }) {
		if (node.element?.localName !== "section") return;
		const fragment = yield node.layoutNextFragment(constraintSpace, breakToken);
		return breakToken ? { fragment, breakToken: null } : { fragment };
	});
	expect(pages.map((boxes) => boxes.map((box) => box[4]))).toEqual([["a"], ["b"], ["after"]]);
});

test.describe("child offsets", () => {
	const place = function* ({ node, constraintSpace }, { ConstraintSpace }) {
		if (node.element?.id !== "box") return;
		const space = new ConstraintSpace({ ...constraintSpace, fixedInlineSize: 50 });
		const fragments = yield node.children.map((child) => child.layoutNextFragment(space));
		fragments.forEach((fragment, i) => {
			fragment.inlineOffset = 20 + 60 * i;
			fragment.blockOffset = 30 + 10 * i;
		});
		return { autoBlockSize: 100, childFragments: fragments };
	};
	const html = "<div id=\"box\"><p>a</p><p>b</p></div><p>after</p>";
	const css = "#box { border: 4px solid; padding: 7px } #box p { margin: 9px }";

	for (const viaTree of [false, true]) {
		test(`start at the border edges of the container${viaTree ? ", from a fragment tree" : ""}`, async ({ page }) => {
			const [boxes] = await layOut(page, { html, css, selector: "p", viaTree }, place);
			expect(boxes).toEqual([
				[20, 30, 50, 20, "a"],
				[80, 40, 50, 20, "b"],
				[0, 100, 300, 20, "after"],
			]);
		});
	}

	test("follow the direction of the container", async ({ page }) => {
		const [boxes] = await layOut(page, { html, css: `${css} #box { direction: rtl } #box p { direction: ltr }`, selector: "#box p" }, place);
		expect(boxes.map(([left, top]) => [left, top])).toEqual([[230, 30], [170, 40]]);
	});

	test("follow the writing mode of the flow", async ({ page }) => {
		const [boxes] = await layOut(page, { html, css: `${css} body, :root { writing-mode: vertical-rl }`, selector: "#box, #box p" }, place);
		const [box, ...children] = boxes;
		const right = ([left, , width]) => left + width;
		expect(children.map((child) => [child[1] - box[1], right(box) - right(child)])).toEqual([[20, 30], [80, 40]]);
	});

	test("a handler splits the container with a break token for each child", async ({ page }) => {
		const text = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
		const pages = await layOut(page, {
			html: `<div id="box"><p>${text(5)}</p><p>${text(2)}</p></div><p>after</p>`,
			css: "p { orphans: 1; widows: 1 }",
			height: 60,
			selector: "p",
		}, function* ({ node, constraintSpace, breakToken }) {
			if (node.element?.id !== "box") return;
			const tokens = breakToken?.childBreakTokens;
			const children = tokens ? tokens.map((token) => token.node) : node.children;
			const space = constraintSpace.forChild({ fixedInlineSize: 15 });
			const fragments = yield children.map((child, i) => child.layoutNextFragment(space, tokens?.[i] ?? null));
			for (const fragment of fragments) fragment.inlineOffset = 100 * node.children.indexOf(fragment.node);
			const blockSize = Math.max(...fragments.map((fragment) => fragment.blockSize));
			const unfinished = fragments.filter((child) => child.breakToken);
			if (unfinished.length === 0) return { autoBlockSize: blockSize, childFragments: fragments };
			return { autoBlockSize: blockSize, childFragments: fragments, breakToken: { childBreakTokens: unfinished.map((child) => child.breakToken) } };
		});
		expect(pages).toEqual([
			[[0, 0, 15, 60, "w0 w1 w2"], [100, 0, 15, 40, "w0 w1"]],
			[[0, 0, 15, 40, "w3 w4"], [0, 40, 300, 20, "after"]],
		]);
	});
});

test.describe("constraints for a child", () => {
	const html = "<div id=\"box\"><p>aaaa bbbb cccc</p><p>dddd</p><p>eeee ffff</p></div>";
	const stackIn60 = function* ({ node }) {
		if (node.element?.id !== "box") return;
		const fragments = yield node.children.map((child) => child.layoutNextFragment({ availableInlineSize: 60 }));
		let blockSize = 0;
		for (const fragment of fragments) {
			fragment.blockOffset = blockSize;
			blockSize += fragment.blockSize;
		}
		return { autoBlockSize: blockSize, childFragments: fragments };
	};

	for (const display of ["block", "flex", "grid"]) {
		test(`each child has the whole availableInlineSize in a ${display} container`, async ({ page }) => {
			const css = `#box { display: ${display} } p:nth-child(2) { width: 50% } p:last-child { max-width: 40px }`;
			const [boxes] = await layOut(page, { html, css, selector: "p" }, stackIn60);
			expect(boxes.map((box) => box.slice(1, 4))).toEqual([[0, 60, 40], [40, 30, 20], [60, 40, 40]]);
		});
	}


	test("inlineSize alone gives the same size for a FragmentResult and its options", async ({ page }) => {
		const [boxes] = await layOut(page, {
			html: "<p></p><p></p>",
			selector: "p",
		}, function ({ node }, { FragmentResult }) {
			if (node.element?.localName !== "p") return;
			const options = { inlineSize: 100 };
			return node.element.nextElementSibling ? options : new FragmentResult(node, options);
		});
		expect(boxes.map((box) => box.slice(2, 4))).toEqual([[100, 0], [100, 0]]);
	});

	test("the CSS block size applies to a FragmentResult and to its options", async ({ page }) => {
		const css = "#box { height: 120px }";
		const pages = await layOut(page, { html, css, height: 50, selector: "[id^=box]" }, function ({ node, breakToken }, { FragmentResult }) {
			if (node.element?.id !== "box") return;
			if (breakToken) return { autoBlockSize: 0 };
			return new FragmentResult(node, { autoBlockSize: 50, breakToken: { data: "more" } });
		});
		expect(pages.map(([box]) => box[3])).toEqual([50, 70]);
	});

	test("percentage block sizes apply when the containing block has a definite height", async ({ page }) => {
		const html = "<div class=\"outer\"><div class=\"size\"></div><div class=\"min\"></div><div class=\"max\"></div></div>";
		const [boxes] = await layOut(page, {
			html: `<div id="definite">${html}</div>${html}`,
			css: `#definite { height: 200px } #definite .outer { height: 80%; padding: 10px; box-sizing: border-box }
				.size { height: calc(50% - 5px); padding: 3px } .min { min-height: 25% } .max { max-height: 10% }`,
			selector: ".size, .min, .max",
		}, function ({ node, constraintSpace }) {
			if (!node.element?.matches(".size, .min, .max")) return;
			return { autoBlockSize: constraintSpace.fixedBlockSize === null ? 20 : 1 };
		});
		// The content box of .outer is 140px high.
		expect(boxes.map((box) => box[3])).toEqual([71, 35, 14, 20, 20, 20]);
	});

	test("a percentage block size inside a measured child resolves against the given space", async ({ page }) => {
		const [boxes] = await layOut(page, {
			html: "<div id=\"box\"><div class=\"half\"><div class=\"half\" id=\"inner\"></div></div></div>",
			css: "#box { height: 90px } .half { height: 50% }",
			selector: "#inner",
		}, function* ({ node, children }) {
			if (node.element?.id === "inner") return { autoBlockSize: 0 };
			if (node.element?.id !== "box") return;
			const child = yield children[0].layoutNextFragment({ availableInlineSize: 100, availableBlockSize: 120 });
			return { autoBlockSize: 0, childFragments: [child] };
		});
		expect(boxes.map((box) => box[3])).toEqual([30]);
	});

	test("fixedBlockSize sets the size of a child", async ({ page }) => {
		const [boxes] = await layOut(page, { html, selector: "p" }, function* ({ node }) {
			if (node.element?.id !== "box") return;
			const fragment = yield node.children[1].layoutNextFragment({ fixedInlineSize: 50, fixedBlockSize: 70 });
			return { autoBlockSize: fragment.blockSize, childFragments: [fragment] };
		});
		expect(boxes).toEqual([[0, 0, 50, 70, "dddd"]]);
	});

	for (const display of ["block", "flex", "grid"]) {
		test(`percentages resolve against the given sizes in a ${display} container`, async ({ page }) => {
			const css = `#box { display: ${display} } p { width: 50%; height: 50% } p:last-child { height: auto; min-height: 75% }`;
			const [boxes] = await layOut(page, { html, css, selector: "p" }, function* ({ node, children }) {
				if (node.element?.id !== "box") return;
				const spaces = [
					{ availableInlineSize: 200, availableBlockSize: 120 },
					{ availableInlineSize: 200, percentageInlineSize: 80, percentageBlockSize: 60 },
					{ availableInlineSize: 200, availableBlockSize: 120 },
				];
				return { autoBlockSize: 100, childFragments: yield children.map((child, i) => child.layoutNextFragment(spaces[i])) };
			});
			expect(boxes.map((box) => box.slice(2, 4))).toEqual([[100, 60], [40, 30], [100, 90]]);
		});
	}

	test("a handler receives the border-box size of its node, which its children do not inherit", async ({ page }) => {
		const [boxes] = await layOut(page, {
			html: "<div id=\"box\"><p>a</p><p>b</p></div>",
			css: "#box { width: 200px; height: 90px; max-height: 60px; padding: 5px } p { width: auto }",
			selector: "#box, p",
		}, function* ({ node, children, constraintSpace }) {
			if (node.element?.id !== "box") return;
			const { fixedInlineSize, fixedBlockSize } = constraintSpace;
			const fragments = yield [
				children[0].layoutNextFragment(constraintSpace),
				children[1].layoutNextFragment({ ...constraintSpace, fixedInlineSize: fixedInlineSize / 2 }),
			];
			return { autoBlockSize: fixedBlockSize, childFragments: fragments };
		});
		expect(boxes.map((box) => Math.round(box[2]))).toEqual([210, 6, 105]);
		expect(boxes.map((box) => box[3])).toEqual([70, 20, 20]);
	});

	test("a copied space leaves out the size of the node, however it is copied", async ({ page }) => {
		const [boxes] = await layOut(page, {
			html: "<div id=\"box\"><p>a</p><p>b</p><p>c</p></div>",
			css: "#box { width: 200px; height: 60px }",
			selector: "p",
		}, function* ({ node, children, constraintSpace }, { ConstraintSpace }) {
			if (node.element?.id !== "box") return;
			const spaces = [{ ...constraintSpace }, new ConstraintSpace(constraintSpace), constraintSpace.forChild()];
			return { autoBlockSize: 20, childFragments: yield children.map((child, i) => child.layoutNextFragment(spaces[i])) };
		});
		expect(boxes.map((box) => [Math.round(box[2]), box[3]])).toEqual([[6, 20], [6, 20], [6, 20]]);
	});

	test("an absolute child is placed once when the handler places children from the second fragmentainer on", async ({ page }) => {
		const pages = await layOut(page, {
			html: "<div id=\"box\"><p id=\"abs\">x</p><p>b</p><p>c</p></div>",
			css: "#box { position: relative } #abs { position: absolute; top: 3px; left: 90px }",
			selector: "p",
		}, function* ({ node, children, breakToken }) {
			if (node.element?.id !== "box") return;
			const index = breakToken?.data ?? 0;
			if (index === 0) return { autoBlockSize: 0, breakToken: { data: 1 } };
			const child = yield children[index - 1].layoutNextFragment({ fixedInlineSize: 50 });
			return { autoBlockSize: child.blockSize, childFragments: [child], breakToken: index === 1 ? { data: 2 } : null };
		});
		expect(pages.map((boxes) => boxes.map((box) => box[4]))).toEqual([[], ["x", "b"], ["c"]]);
	});

	test("intrinsicSizes() gives the narrowest and widest size of a child", async ({ page }) => {
		const [boxes] = await layOut(page, { html, css: "p { padding: 0 5px } p:nth-child(2) { width: 70px }", selector: "p" }, function* ({ node, children }) {
			if (node.element?.id !== "box") return;
			const sizes = yield children.slice(0, 2).map((child) => child.intrinsicSizes());
			const [text, fixed] = sizes.map(({ minContentSize, maxContentSize }) => [Math.round(minContentSize), Math.round(maxContentSize)]);
			const fragments = yield children.slice(0, 2).map((child, i) => child.layoutNextFragment({ fixedInlineSize: [text, fixed][i][0], fixedBlockSize: [text, fixed][i][1] }));
			return { autoBlockSize: 100, childFragments: fragments };
		});
		expect(boxes.map((box) => box.slice(2, 4))).toEqual([[34, 94], [80, 80]]);
	});

	test("a handler receives data and passes some back", async ({ page }) => {
		const [boxes] = await layOut(page, {
			html: "<div id=\"box\"><div id=\"inner\"></div></div>",
			css: "#box { width: 200px }",
			selector: "#box, #inner",
		}, function* ({ node, constraintSpace }) {
			const { fixedInlineSize, data } = constraintSpace;
			if (node.element?.id === "inner") {
				return { autoBlockSize: data.blockSize, data: fixedInlineSize };
			}
			if (node.element?.id !== "box") return;
			const child = yield node.children[0].layoutNextFragment({ fixedInlineSize: fixedInlineSize / 2, data: { blockSize: 30 } });
			return { autoBlockSize: child.data, childFragments: [child] };
		});
		expect(boxes.map((box) => box.slice(2, 4))).toEqual([[200, 100], [100, 30]]);
	});
});

test("data in a break token comes back in the next fragmentainer", async ({ page }) => {
	const pages = await layOut(page, {
		html: "<div id=\"box\"><p>a</p><p>b</p><p>c</p></div><p>after</p>",
		selector: "p",
	}, function* ({ node, breakToken }) {
		if (node.element?.id !== "box") return;
		const index = breakToken?.data ?? 0;
		const child = yield node.children[index].layoutNextFragment({ fixedInlineSize: 50 });
		return { autoBlockSize: child.blockSize, childFragments: [child], breakToken: index < 2 ? { data: index + 1 } : null };
	});
	expect(pages.map((boxes) => boxes.map((box) => box[4]))).toEqual([["a"], ["b"], ["c", "after"]]);
});

test("the engine positions absolute children, and moves relative ones from their offsets", async ({ page }) => {
	const [boxes] = await layOut(page, {
		html: "<div id=\"box\"><p id=\"abs\">a</p><p id=\"rel\">b</p></div>",
		css: `#box { position: relative; padding: 5px } p { width: 50px }
			#abs { position: absolute; top: 3px; left: 90px } #rel { position: relative; top: 4px; left: 10% }`,
		selector: "p",
	}, function* ({ node, children }) {
		if (node.element?.id !== "box") return;
		const [relative] = yield children.map((child) => child.layoutNextFragment({ availableInlineSize: 100 }));
		relative.inlineOffset = 20;
		return { autoBlockSize: relative.blockSize, childFragments: [relative] };
	});
	expect(boxes).toEqual([[90, 3, 50, 20, "a"], [49, 4, 50, 20, "b"]]);
});

test.describe("handlers inside a measured child", () => {
	/** Place the children of `.stack` below each other, 10px in, trying another width first. */
	const stack = function* ({ node, constraintSpace }, { ConstraintSpace }) {
		if (!node.element?.matches(".stack")) return;
		const at = (fixedInlineSize) => node.children.map((child) =>
			child.layoutNextFragment(new ConstraintSpace({ ...constraintSpace, fixedInlineSize })));
		const [fragments] = [yield at(node.inlineSize - 20), yield at(50)];
		let blockSize = 0;
		for (const fragment of fragments.filter(Boolean)) {
			fragment.inlineOffset = 10;
			fragment.blockOffset = blockSize;
			blockSize += fragment.blockSize;
		}
		return { autoBlockSize: blockSize, childFragments: fragments.filter(Boolean) };
	};

	test("a handled container nests in another", async ({ page }) => {
		const [boxes] = await layOut(page, {
			html: "<div class=\"stack\"><div class=\"stack\"><p>a</p><p>b</p></div><p>c</p></div><p>after</p>",
			selector: "p",
		}, stack);
		expect(boxes).toEqual([
			[20, 0, 260, 20, "a"],
			[20, 20, 260, 20, "b"],
			[10, 40, 280, 20, "c"],
			[0, 60, 300, 20, "after"],
		]);
	});

	test("a removed node is collected once and not composed, however often it was measured", async ({ page }) => {
		const result = await page.evaluate(async ({ source, STYLES }) => {
			const engine = { ...await import("/src/index.js"), ...await import("/src/fragmentation.js") };
			const { Fragmenter, LayoutHandler, REMOVED } = engine;
			const run = new Function(`return ${source}`)();
			let removed = [];
			class Stack extends LayoutHandler {
				layoutNode(input) {
					return run(input, engine);
				}
			}
			class Asides extends LayoutHandler {
				layoutNode({ node, isRoot }) {
					if (isRoot) removed = [];
					if (node.element?.localName !== "aside") return;
					removed.push(node.element);
					return REMOVED;
				}
				discardLayout({ node }) {
					removed = removed.filter((element) => !node.element?.contains(element));
				}
			}
			const styles = new CSSStyleSheet();
			styles.replaceSync(STYLES);
			const template = document.createElement("template");
			template.innerHTML = `<div class="stack"><aside id="child"></aside><div><aside id="nested"></aside><p>a</p></div></div>
				<div class="stack"><aside id="only">b</aside></div>`;
			const flow = new Fragmenter(template.content, { width: 300, height: 400, styles, handlers: [Stack, Asides] });
			const pages = [...flow].map((el) => el.querySelectorAll("aside").length);
			flow.destroy();
			return { pages, removed: removed.map(({ id }) => id) };
		}, { source: stack.toString(), STYLES });
		expect(result).toEqual({ pages: [0], removed: ["child", "nested", "only"] });
	});

	test("a child that a handler moves is laid out anyway", async ({ page }) => {
		const pages = await layOut(page, {
			html: "<div class=\"stack\"><p>a</p><p class=\"moved\">b</p></div>",
			selector: "p",
		}, new Function(`return function* (input, engine) {
			const { node } = input;
			if (node.element?.matches(".moved")) {
				return { fragment: null, breakToken: engine.BlockBreakToken.createBreakBefore(node) };
			}
			return yield* (${stack.toString()})(input, engine);
		}`)());
		expect(pages).toEqual([[[10, 0, 280, 20, "a"], [10, 20, 280, 20, "b"]]]);
	});

	test("a fixed child is drawn in every fragmentainer", async ({ page }) => {
		const pages = await layOut(page, {
			html: "<div class=\"stack\"><p>a</p><p class=\"fixed\">f</p></div><div style=\"height: 100px\"></div>",
			css: "@page { size: 300px 80px; margin: 0 } .fixed { position: fixed; top: 5px; left: 7px }",
			selector: ".fixed",
		}, stack);
		expect(pages.map((boxes) => boxes.map(([left, top]) => [left, top]))).toEqual([[[7, 5]], [[7, 5]]]);
	});
});

test("a placed child and its container leave positioned descendants to an ancestor", async ({ page }) => {
	const [boxes] = await layOut(page, {
		html: "<div id=\"outer\"><div id=\"lead\"></div><div id=\"box\"><p id=\"abs\">x</p><p id=\"b\">b<i id=\"deep\">d</i></p></div></div>",
		css: `#outer { position: relative } #lead { height: 50px }
			#abs { position: absolute; top: 3px; left: 90px } #deep { position: absolute; top: 7px; left: 120px }`,
		selector: "#abs, #b, #deep",
	}, function* ({ node, children }) {
		if (node.element?.id !== "box") return;
		const [child] = yield children.map((child) => child.layoutNextFragment({ fixedInlineSize: 50 }));
		return { autoBlockSize: child.blockSize, childFragments: [child] };
	});
	expect(boxes.map(([left, top]) => [left, top])).toEqual([[90, 3], [0, 50], [120, 7]]);
});

test("the children of a result can be columns", async ({ page }) => {
	const [boxes] = await layOut(page, {
		html: "<div id=\"box\"><p>a</p><p>b</p><p>c</p></div>",
		css: "#box { columns: 2; column-gap: 20px }",
		selector: "p",
	}, function ({ node }, { ColumnFlow, ConstraintSpace, layoutNode }) {
		if (node.element?.id !== "box") return;
		const spaceOf = (fragmentainerBlockSize) =>
			new ConstraintSpace({ availableInlineSize: 140, fragmentainerBlockSize, blockFragmentationType: "column" });
		const flow = new ColumnFlow(node);
		// The browser would put two paragraphs in the first column.
		const first = layoutNode(flow, spaceOf(20));
		const second = layoutNode(flow, spaceOf(40), first.breakToken);
		return {
			blockSize: 40,
			childFragments: [first.fragment, second.fragment],
			multicolData: { columnWidth: 140, columnGap: 20, columnCount: 2, columnHeight: 40, rowStarts: [0] },
		};
	});
	expect(boxes).toEqual([[0, 0, 140, 20, "a"], [160, 0, 140, 20, "b"], [160, 20, 140, 20, "c"]]);
});

test("root-level placed children compose with their offsets, live and from a fragment tree", async ({ page }) => {
	const placeRoot = function* ({ isRoot, children }) {
		if (!isRoot) return;
		const fragments = yield children.map((child) => child.layoutNextFragment({ fixedInlineSize: 50 }));
		fragments.forEach((fragment, i) => {
			fragment.inlineOffset = 15 + 70 * i;
			fragment.blockOffset = 20 + 10 * i;
		});
		return { autoBlockSize: 80, childFragments: fragments };
	};
	for (const viaTree of [false, true]) {
		const [boxes] = await layOut(page, { html: "<p>a</p><p>b</p>", selector: "p", viaTree }, placeRoot);
		expect(boxes).toEqual([[15, 20, 50, 20, "a"], [85, 30, 50, 20, "b"]]);
	}
});

test("nested availableInlineSize wins over outer fixedInlineSize, and intrinsicSizes works in flex", async ({ page }) => {
	const [nested] = await layOut(page, {
		html: "<div id=\"outer\"><div id=\"inner\"><p>a</p></div></div>",
		css: "#inner p { width: 50% }",
		selector: "p",
	}, function* ({ node, children }) {
		if (node.element?.id === "outer") {
			const child = yield children[0].layoutNextFragment({ fixedInlineSize: 200 });
			return { autoBlockSize: child.blockSize, childFragments: [child] };
		}
		if (node.element?.id === "inner") {
			const child = yield children[0].layoutNextFragment({ availableInlineSize: 80 });
			return { autoBlockSize: child.blockSize, childFragments: [child] };
		}
	});
	expect(nested.map((box) => box[2])).toEqual([40]);

	const [flexIntrinsic] = await layOut(page, {
		html: "<div id=\"box\"><p>aaaa bbbb cccc</p><p>dddd eeee ffff</p></div>",
		css: "#box { display: flex; width: 100px } #box p { flex: 1 }",
		selector: "p",
	}, function* ({ node, children }) {
		if (node.element?.id !== "box") return;
		const sizes = yield children.map((child) => child.intrinsicSizes());
		const fragments = yield children.map((child, i) => child.layoutNextFragment({
			fixedInlineSize: Math.round(sizes[i].minContentSize),
			fixedBlockSize: Math.round(sizes[i].maxContentSize),
		}));
		return { autoBlockSize: 100, childFragments: fragments };
	});
	expect(flexIntrinsic.map((box) => box.slice(2, 4))).toEqual([[24, 84], [24, 84]]);
});

test("split placed child with nested block is not stretched by fillSplitBoxes, and styleMap reads do not poison siblings", async ({ page }) => {
	const pages = await layOut(page, {
		html: "<div id=\"box\"><div id=\"col\"><section><p>w0 w1 w2 w3 w4</p></section></div></div><p>after</p>",
		css: "p { orphans: 1; widows: 1 }",
		height: 200,
		selector: "#col, p",
	}, function* ({ node, children, breakToken }) {
		if (node.element?.id !== "box") return;
		const token = breakToken?.childBreakTokens?.[0] ?? null;
		const col = yield children[0].layoutNextFragment({
			fixedInlineSize: 15,
			availableBlockSize: 60,
			fragmentainerBlockSize: 60,
			blockFragmentationType: "page",
		}, token);
		col.blockOffset = 10;
		return {
			autoBlockSize: 80,
			childFragments: [col],
			breakToken: col.breakToken ? { childBreakTokens: [col.breakToken] } : null,
		};
	});
	expect(pages[0][0].slice(1, 4)).toEqual([10, 15, 60]);
	expect(pages[1].at(-1)).toEqual([0, 80, 300, 20, "after"]);

	// Reading styleMap.get("inline-size") during fixedInlineSize measurement must not poison a sibling's intrinsicSizes().
	const [sizes] = await layOut(page, {
		html: "<div id=\"box\"><p>aaaa bbbb</p><p>cccc dddd</p></div>",
		selector: "p",
	}, function* ({ node, children }) {
		if (node.element?.id === "box") {
			const first = yield children[0].layoutNextFragment({ fixedInlineSize: 60 });
			const { minContentSize } = yield children[1].intrinsicSizes();
			const second = yield children[1].layoutNextFragment({ fixedInlineSize: Math.round(minContentSize) });
			return { autoBlockSize: 40, childFragments: [first, second] };
		}
		if (node.element?.localName === "p") {
			void node.styleMap.get("inline-size");
		}
	});
	expect(sizes.map((box) => box[2])).toEqual([60, 24]);
});

test("inlineSize: 0 applies, restoreSpaces runs after layout(), and stacked handlers do not duplicate abspos", async ({ page }) => {
	const [zeroWidth] = await layOut(page, {
		html: "<p>a</p>",
		selector: "p",
	}, function ({ node }) {
		if (node.element?.localName === "p") return { blockSize: 20, inlineSize: 0 };
	});
	expect(zeroWidth[0].slice(2, 4)).toEqual([0, 20]);

	const [afterLayout] = await layOut(page, {
		html: "<div id=\"box\"><p>a</p></div>",
		css: "#box { width: 200px; height: 60px } #box p { width: 50px }",
		selector: "p",
	}, function* ({ node, children, constraintSpace, layout }) {
		if (node.element?.id !== "box") return;
		yield layout();
		const measured = yield children[0].layoutNextFragment(constraintSpace);
		return { autoBlockSize: measured.blockSize, childFragments: [measured] };
	});
	expect(afterLayout[0].slice(2, 4)).toEqual([50, 20]);

	const absCount = await page.evaluate(async () => {
		const { Fragmenter, LayoutHandler } = await import("/src/index.js");
		class Outer extends LayoutHandler {
			*layoutNode({ node, layout }) {
				if (node.element?.id !== "box") return;
				const { fragment } = yield layout();
				return { autoBlockSize: fragment.blockSize, childFragments: fragment.childFragments };
			}
		}
		class Inner extends LayoutHandler {
			*layoutNode({ node, children }) {
				if (node.element?.id !== "box") return;
				const fragments = yield children.map((child) => child.layoutNextFragment({ fixedInlineSize: 50 }));
				return { autoBlockSize: 40, childFragments: fragments };
			}
		}
		const tpl = document.createElement("template");
		tpl.innerHTML = "<div id=\"box\" style=\"position:relative\"><p id=\"abs\" style=\"position:absolute\">x</p><p>b</p></div>";
		const flow = new Fragmenter(tpl.content, { width: 200, height: 200, handlers: [Outer, Inner] });
		const [el] = flow;
		const count = el.querySelectorAll("#abs").length;
		flow.destroy();
		return count;
	});
	expect(absCount).toBe(1);
});
