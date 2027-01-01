import { test, expect } from "../browser-fixture.js";

/**
 * Lay out `html` on 300 x 400 pages with 20px lines and 100px figures.
 *
 * @returns {Promise<{ pages: string[][], borders: string[][], attempts: number }>}
 *   The first word of each paragraph line and the `id` of each figure, by page;
 *   the block-end border of each `section`; and how often a page was laid out.
 */
function layOut(page, html) {
	return page.evaluate(async (source) => {
		const { Fragmenter, LayoutHandler } = await import("/src/index.js");
		const { BlockBreakToken } = await import("/src/fragmentation.js");

		class FigureToNextPage extends LayoutHandler {
			#isWaiting = false;

			layoutNode({ node, constraintSpace, breakToken, isRoot }) {
				if (isRoot) this.#isWaiting = false;
				if (node.element?.localName !== "figure") return;
				const isStarted = breakToken && !breakToken.isBreakBefore;
				if (isStarted || constraintSpace.isAtFragmentainerStart) return;
				// Later figures wait too, to keep their order.
				if (!this.#isWaiting && node.blockSize <= constraintSpace.availableBlockSize) return;
				this.#isWaiting = true;
				return { fragment: null, breakToken: BlockBreakToken.createBreakBefore(node) };
			}
		}

		let attempts = 0;
		class CountAttempts extends LayoutHandler {
			afterLayout() {
				attempts++;
				return null;
			}
		}

		const styles = new CSSStyleSheet();
		styles.replaceSync(`
			p, figure { margin: 0; font: 16px/20px monospace; orphans: 1; widows: 1; }
			figure { block-size: 100px; break-inside: avoid; }
			section { border: 1px solid; }
		`);
		const template = document.createElement("template");
		template.innerHTML = source;
		const flow = new Fragmenter(template.content, {
			width: 300,
			height: 400,
			styles: [styles],
			handlers: [FigureToNextPage, CountAttempts],
		});
		const pages = [];
		const borders = [];
		for (const el of flow) {
			document.body.append(el);
			pages.push([...el.querySelectorAll("p, figure")].flatMap((box) =>
				box.localName === "figure"
					? box.id || box.querySelector("p").textContent
					: box.closest("figure") ? [] : box.innerText.trim().split(/\s+/),
			));
			borders.push([...el.querySelectorAll("section")].map((box) => getComputedStyle(box).borderBlockEndWidth));
			el.remove();
		}
		flow.destroy();
		return { pages, borders, attempts };
	}, html);
}

const lines = (name, count) =>
	`<p>${Array.from({ length: count }, (_, i) => `${name}${i + 1}`).join("<br>")}</p>`;
const words = (name, from, to) =>
	Array.from({ length: to - from + 1 }, (_, i) => `${name}${from + i}`);

test.describe("moving a box to the next fragmentainer", () => {
	test("moves a figure that does not fit and fills the gap with the content after it", async ({ page }) => {
		const { pages, attempts } = await layOut(page, `${lines("a", 17)}<figure id="fig"></figure>${lines("b", 10)}`);

		expect(pages).toEqual([
			[...words("a", 1, 17), ...words("b", 1, 3)],
			["fig", ...words("b", 4, 10)],
		]);
		expect(attempts).toBe(2);
	});

	test("keeps a section open for its last figure", async ({ page }) => {
		const { pages, borders } = await layOut(
			page,
			`<section>${lines("a", 17)}<figure id="fig"></figure></section>${lines("b", 4)}`,
		);

		expect(pages).toEqual([
			[...words("a", 1, 17), ...words("b", 1, 2)],
			["fig", ...words("b", 3, 4)],
		]);
		expect(borders).toEqual([["0px"], ["1px"]]);
	});

	test("keeps figures in order", async ({ page }) => {
		const { pages } = await layOut(
			page,
			`${lines("a", 14)}<section><figure id="tall" style="block-size: 200px"></figure></section>
			<figure id="short"></figure>${lines("b", 8)}`,
		);

		expect(pages).toEqual([
			[...words("a", 1, 14), ...words("b", 1, 6)],
			["tall", "short", ...words("b", 7, 8)],
		]);
	});

	test("keeps the forced break before a moved figure", async ({ page }) => {
		const { pages } = await layOut(
			page,
			`<section>${lines("a", 17)}<figure id="fig" style="break-before: page"></figure>${lines("b", 2)}</section>`,
		);

		expect(pages).toEqual([words("a", 1, 17), ["fig", ...words("b", 1, 2)]]);
	});

	test("does not repeat the content after a moved figure with a forced break", async ({ page }) => {
		const { pages } = await layOut(
			page,
			`${lines("a", 17)}<figure id="fig" style="break-after: page"></figure>${lines("b", 2)}`,
		);

		expect(pages).toEqual([[...words("a", 1, 17), ...words("b", 1, 2)], ["fig"]]);
	});

	test("places a figure that only a repeated header precedes", async ({ page }) => {
		const { pages } = await layOut(
			page,
			`<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>${lines("a", 1)}</td></tr>
			<tr><td><figure id="fig" style="block-size: 390px"></figure></td></tr></tbody></table>`,
		);

		expect(pages.slice(0, 2)).toEqual([["a1"], ["fig"]]);
	});

	test("continues a started paragraph after a figure that splits", async ({ page }) => {
		const { pages } = await layOut(
			page,
			`${lines("a", 17)}<figure style="block-size: auto; break-inside: auto">${lines("f", 30)}</figure>${lines("b", 8)}`,
		);

		const text = pages.map((words) => words.filter((word) => !word.startsWith("f")));
		expect(text).toEqual([[...words("a", 1, 17), ...words("b", 1, 3)], [], words("b", 4, 8)]);
	});
});

/**
 * Lay out `html` on 300 x 400 pages with the handler classes `define` returns.
 *
 * @returns {Promise<number[][][]>} The width and height of each `figure`, `b`
 *   and `p`, and its distance from the top of the page, by page.
 */
function layOutWith(page, html, define) {
	return page.evaluate(async ([source, body]) => {
		const { Fragmenter, ...api } = await import("/src/index.js");
		const { Fragment, BlockBreakToken } = await import("/src/fragmentation.js");
		const styles = new CSSStyleSheet();
		styles.replaceSync("p, figure { margin: 0; font: 16px/20px monospace; } figure { block-size: 200px; padding: 10px; }");
		const template = document.createElement("template");
		template.innerHTML = source;
		const flow = new Fragmenter(template.content, {
			width: 300,
			height: 400,
			styles: [styles],
			handlers: new Function("api", `return (${body})(api)`)({ ...api, Fragment, BlockBreakToken }),
		});
		const pages = [];
		for (const el of flow) {
			document.body.append(el);
			const { top } = el.getBoundingClientRect();
			pages.push([...el.querySelectorAll("figure, b, p")].map((box) => {
				const rect = box.getBoundingClientRect();
				return [rect.width, rect.height, rect.top - top];
			}));
			el.remove();
		}
		flow.destroy();
		return pages;
	}, [html, define.toString()]);
}

test.describe("changing a box's layout", () => {
	test("writes the size a handler sets and lays out what follows after it", async ({ page }) => {
		const pages = await layOutWith(page, "<figure></figure><p>a</p>", ({ LayoutHandler, Fragment }) => [
			class Halve extends LayoutHandler {
				layoutNode({ node }) {
					if (node.element?.localName !== "figure") return;
					const fragment = new Fragment(node, node.blockSize / 2);
					fragment.inlineSize = 150;
					return { fragment };
				}
			},
		]);

		expect(pages).toEqual([[[150, 110, 0], [300, 20, 110]]]);
	});

	test("moves a box whose set size does not fit", async ({ page }) => {
		const pages = await layOutWith(
			page,
			"<p style=\"block-size: 320px\"></p><figure></figure><p>a</p>",
			({ LayoutHandler, Fragment }) => [
				class PassThrough extends LayoutHandler {
					*layoutNode({ layout }) {
						return yield layout();
					}
				},
				class Halve extends LayoutHandler {
					layoutNode({ node }) {
						if (node.element?.localName !== "figure") return;
						return { fragment: new Fragment(node, node.blockSize / 2) };
					}
				},
			],
		);

		expect(pages).toEqual([[[300, 320, 0]], [[300, 110, 0], [300, 20, 110]]]);
	});

	test("moves a box that no longer fits after growing", async ({ page }) => {
		const pages = await layOutWith(
			page,
			"<p style=\"block-size: 320px\"></p><b style=\"display: block; block-size: 20px\"></b>",
			({ LayoutHandler }) => [
				class Grow extends LayoutHandler {
					*layoutNode({ node, layout }) {
						if (node.element?.localName !== "b") return;
						const result = yield layout();
						result.fragment.blockSize = 100;
						return result;
					}
				},
			],
		);

		expect(pages).toEqual([[[300, 320, 0]], [[300, 100, 0]]]);
	});

	test("places a moved box on a page that would be empty", async ({ page }) => {
		const pages = await layOutWith(
			page,
			"<p>a</p><section><figure></figure><figure></figure></section>",
			({ LayoutHandler, BlockBreakToken }) => [
				class MoveFigures extends LayoutHandler {
					layoutNode({ node }) {
						if (node.element?.localName !== "figure") return;
						return { fragment: null, breakToken: BlockBreakToken.createBreakBefore(node) };
					}
				},
			],
		);

		expect(pages).toEqual([[[300, 20, 0]], [[300, 220, 0]], [[300, 220, 0]]]);
	});

	test("layout() runs the next handler in the space it is given", async ({ page }) => {
		const pages = await layOutWith(
			page,
			"<section><p>a</p><p>b</p></section>",
			({ LayoutHandler, ConstraintSpace }) => [
				class Narrow extends LayoutHandler {
					*layoutNode({ node, constraintSpace, layout }) {
						if (node.element?.localName !== "section") return;
						return yield layout({
							constraintSpace: new ConstraintSpace({ ...constraintSpace, availableBlockSize: 30 }),
						});
					}
				},
				class Check extends LayoutHandler {
					layoutNode({ node, constraintSpace }) {
						if (node.element?.localName === "section" && constraintSpace.availableBlockSize !== 30) {
							throw new Error("The next handler did not receive the space");
						}
					}
				},
			],
		);

		expect(pages).toEqual([[[300, 20, 0]], [[300, 20, 0]]]);
	});

	test("removes a float", async ({ page }) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler, REMOVED } = await import("/src/index.js");
			class RemoveNotes extends LayoutHandler {
				layoutNode({ node }) {
					if (node.element?.matches(".note")) return REMOVED;
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<p>a <span class=\"note\" style=\"float: left\">note</span>b</p>";
			const flow = new Fragmenter(template.content, { width: 300, height: 400, handlers: [RemoveNotes] });
			const text = [...flow].map((el) => el.textContent);
			flow.destroy();
			return text;
		});
		expect(pages).toEqual(["a b"]);
	});

	for (const [name, moves, expected] of [
		["removes a float and gives its room to the text", false, [40, 40]],
		["moves a float to the next page once", true, [40, 34, 6]],
	]) {
		test(name, async ({ page }) => {
			const pages = await page.evaluate(async (moves) => {
				const { Fragmenter, LayoutHandler, REMOVED } = await import("/src/index.js");
				const { BlockBreakToken } = await import("/src/fragmentation/tokens.js");
				class TakeOut extends LayoutHandler {
					layoutNode({ node, breakToken }) {
						if (!node.element?.matches(".note") || breakToken) return;
						return moves ? { fragment: null, breakToken: BlockBreakToken.createBreakBefore(node) } : REMOVED;
					}
				}
				const words = (count) => "sixsix ".repeat(count);
				const template = document.createElement("template");
				template.innerHTML = `<p>${words(12)}</p><div class="note" style="float: left; width: 100px; height: 60px"></div><p>${words(68)}</p>`;
				const styles = new CSSStyleSheet();
				styles.replaceSync("body, p { margin: 0; font: 16px/20px monospace; orphans: 1; widows: 1 }");
				const flow = new Fragmenter(template.content, { width: 280, height: 200, styles: [styles], handlers: [TakeOut] });
				const counts = [...flow].map((el) => el.textContent.match(/sixsix/g).length);
				flow.destroy();
				return counts;
			}, moves);
			expect(pages).toEqual(expected);
		});
	}

	test("lays a page out again when afterLayout() asks", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler, REMOVED } = await import("/src/index.js");
			const words = (count) => "sixsix ".repeat(count);
			const run = (html, handler) => {
				const template = document.createElement("template");
				template.innerHTML = html;
				const styles = new CSSStyleSheet();
				styles.replaceSync("body, p { margin: 0; font: 16px/20px monospace; orphans: 1; widows: 1 } .wide { letter-spacing: 9.6px }");
				const flow = new Fragmenter(template.content, { width: 280, height: 200, styles: [styles], handlers: [handler] });
				const counts = [...flow].map((el) => el.textContent.match(/sixsix/g).length);
				flow.destroy();
				return counts;
			};
			class DropFigure extends LayoutHandler {
				dropped = false;
				layoutNode({ node }) {
					if (this.dropped && node.element?.matches("figure")) return REMOVED;
				}
				afterLayout() {
					if (this.dropped) return null;
					this.dropped = true;
					return { relayout: true };
				}
			}
			class WidenSecondPage extends LayoutHandler {
				afterLayout({ fragment, breakToken }) {
					const { element } = fragment.childFragments[0].node;
					if (!breakToken || element.matches(".wide")) return null;
					this.stamps.setAttribute(element, "class", "wide");
					return { relayout: true };
				}
			}
			let layouts = 0;
			class AlwaysAsks extends LayoutHandler {
				afterLayout() {
					layouts++;
					return { relayout: true };
				}
			}
			return {
				dropped: run(`<figure style="float: left; margin: 0; width: 100px; height: 100px"></figure><p>${words(60)}</p>`, DropFigure),
				widened: run(`<p>${words(80)}</p>`, WidenSecondPage),
				endless: run(`<p>${words(60)}</p>`, AlwaysAsks),
				layouts,
			};
		});
		expect(result.dropped).toEqual([40, 20]);
		expect(result.widened).toEqual([40, 20, 20]);
		expect(result.endless).toEqual([40, 20]);
		expect(result.layouts).toBe(8);
	});

	test("removes and moves flex, grid and table items", async ({ page }) => {
		const cases = ["display: flex", "display: grid"].map((style) =>
			`<div style="${style}">${["remove", "move", ""].map((to, i) => `<b data-to="${to}" style="grid-row: 1">${"abc"[i]}</b>`).join("")}</div>`,
		);
		cases.push("<table><tr><td data-to=\"remove\"><b>a</b></td><td data-to=\"move\"><b>b</b></td><td><p>c</p></td></tr></table>");
		for (const html of cases) {
			const pages = await page.evaluate(async (source) => {
				const { Fragmenter, LayoutHandler, REMOVED } = await import("/src/index.js");
				const { BlockBreakToken } = await import("/src/fragmentation.js");
				class ByAttribute extends LayoutHandler {
					layoutNode({ node, breakToken }) {
						const to = node.element?.dataset.to;
						if (to === "remove") return REMOVED;
						if (to !== "move" || breakToken) return;
						return { fragment: null, breakToken: BlockBreakToken.createBreakBefore(node) };
					}
				}
				const template = document.createElement("template");
				template.innerHTML = source;
				const flow = new Fragmenter(template.content, { width: 300, height: 400, handlers: [ByAttribute] });
				const text = [...flow].map((el) => el.textContent.trim());
				flow.destroy();
				return text;
			}, html);
			expect(pages).toEqual(["c", "b"]);
		}
	});

	test("reports the boxes whose layout is not used", async ({ page }) => {
		const discarded = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			const { Fragment } = await import("/src/fragmentation.js");
			const ids = [];
			class Grow extends LayoutHandler {
				layoutNode({ node }) {
					if (node.element?.id === "grown") return { fragment: new Fragment(node, 200) };
				}
			}
			class Record extends LayoutHandler {
				layoutNode() {}
				discardLayout({ node }) {
					ids.push(node.element.id);
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<div style=\"height: 50px\"></div><div id=\"grown\"><div>b</div></div>";
			const flow = new Fragmenter(template.content, { width: 200, height: 220, handlers: [Grow, Record] });
			flow.flow();
			flow.destroy();
			return ids;
		});

		expect(discarded).toEqual(["grown"]);
	});

	test("ends a hook whose box moves to the next fragmentainer", async ({ page }) => {
		const events = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			const events = [];
			class Trace extends LayoutHandler {
				*layoutNode({ node, layout }) {
					if (node.element?.id !== "tall") return;
					events.push("asked");
					try {
						const result = yield layout();
						events.push("laid out");
						return result;
					} finally {
						events.push("ended");
					}
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<div style=\"height: 150px\"></div><div id=\"tall\" style=\"height: 100px; overflow: auto\"></div>";
			const flow = new Fragmenter(template.content, { width: 200, height: 200, handlers: [Trace] });
			flow.flow();
			flow.destroy();
			return events;
		});

		expect(events).toEqual(["asked", "ended", "asked", "laid out", "ended"]);
	});

	test("throws a layout error inside the hook that asked for the layout", async ({ page }) => {
		const events = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			const events = [];
			class Guard extends LayoutHandler {
				*layoutNode({ node, layout }) {
					if (node.element?.id === "inner") throw new Error("broken");
					if (node.element?.id !== "outer") return;
					try {
						yield node.layoutNextFragment(null);
					} catch {
						events.push("not measured");
					}
					try {
						return yield layout();
					} catch (error) {
						events.push(error.message);
						throw error;
					} finally {
						events.push("ended");
					}
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<div id=\"outer\"><p id=\"inner\">a</p></div>";
			const flow = new Fragmenter(template.content, { width: 200, height: 200, handlers: [Guard] });
			try {
				flow.flow();
			} catch (error) {
				events.push(`flow: ${error.message}`);
			}
			flow.destroy();
			return events;
		});

		expect(events).toEqual(["not measured", "broken", "ended", "flow: broken"]);
	});

	test("reports a layout() whose result is dropped", async ({ page }) => {
		await expect(layOutWith(page, "<p>a</p>", ({ LayoutHandler }) => [
			class Forgetful extends LayoutHandler {
				*layoutNode({ layout }) {
					yield layout();
				}
			},
		])).rejects.toThrow("Forgetful.layoutNode() yielded layout() but returned nothing");
	});

	test("runs layout hooks that are plain methods", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler, REMOVED } = await import("/src/index.js");
			let rendered;
			class Plain extends LayoutHandler {
				beforeLayout() {
					return { reserved: { blockStart: 30 }, data: ["before"] };
				}

				layoutNode({ node }) {
					if (node.element?.id === "gone") return REMOVED;
				}

				afterLayout({ data }) {
					return { data: [...data, "after"] };
				}

				renderFragment({ data }) {
					rendered = data;
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<div id=\"gone\">a</div><div id=\"sized\" style=\"height: 50px\">b</div><div id=\"last\">c</div>";
			const flow = new Fragmenter(template.content, { width: 200, height: 200, handlers: [Plain] });
			const [el] = flow;
			document.body.append(el);
			const { top } = el.getBoundingClientRect();
			const boxes = [...el.querySelectorAll("div[id]")].map((box) => [box.id, box.getBoundingClientRect().top - top]);
			el.remove();
			flow.destroy();
			return { boxes, rendered };
		});

		expect(result).toEqual({ boxes: [["sized", 30], ["last", 80]], rendered: ["before", "after"] });
	});

	test("rejects re-yielding layout(), batching layout(), and yielding null", async ({ page }) => {
		await expect(layOutWith(page, "<p>a</p>", ({ LayoutHandler }) => [
			class ReYield extends LayoutHandler {
				*layoutNode({ layout }) {
					const request = layout();
					yield request;
					return yield request;
				}
			},
		])).rejects.toThrow("layoutNode() yielded layout() twice");

		await expect(layOutWith(page, "<p>a</p>", ({ LayoutHandler }) => [
			class Batched extends LayoutHandler {
				*layoutNode({ layout }) {
					const [result] = yield [layout()];
					return result;
				}
			},
		])).rejects.toThrow("layoutNode() must yield layout() on its own");

		await expect(layOutWith(page, "<p>a</p>", ({ LayoutHandler }) => [
			class NullYield extends LayoutHandler {
				*layoutNode() {
					yield null;
				}
			},
		])).rejects.toThrow();
	});
});
