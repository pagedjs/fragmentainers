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
