import { test, expect } from "../browser-fixture.js";

/**
 * Lay out ten 20px lines broken by <br>, with a span on each line, and run
 * findBreakBefore for every requested anchor during each fragmentainer's
 * afterFragmentLayout, while the measurement DOM is live.
 */
async function findBreaks(page, { height, style = "", prefix = "", queries }) {
	return page.evaluate(
		async ({ height, style, prefix, queries }) => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { findBreakBefore } = await import("/src/fragmentation.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			// Pages laid out so far; retries of a page are not expected here.
			const results = [];
			class Probe extends LayoutHandler {
				afterFragmentLayout({ fragment, breakToken }) {
					const index = results.length;
					for (const query of queries.filter((entry) => entry.page === index)) {
						const anchor = query.anchor === "missing"
							? document.createElement("span")
							: findIn(fragment, query.anchor);
						query.result = findBreakBefore({ fragment, anchor, breakToken, boundary: query.boundary });
					}
					results.push(index);
					return null;
				}
			}
			const findIn = (fragment, id) => {
				const visit = (current) => {
					const items = current.node?.inlineItemsData?.items;
					const hit = items?.find((item) => item.element?.id === id);
					if (hit) return hit.element;
					for (const child of current.childFragments) {
						const found = child.node && visit(child);
						if (found) return found;
					}
					return null;
				};
				return visit(fragment);
			};
			const original = Fragmenter.handlers;
			Fragmenter.handlers = [...original, Probe];
			try {
				const template = document.createElement("template");
				const lines = Array.from({ length: 10 }, (_, i) => `<span id="s${i}">line ${i}</span>`).join("<br>");
				template.innerHTML = `${prefix}<p id="p" style="margin:0;line-height:20px;${style}">${lines}</p>`;
				const flow = new Fragmenter(template.content, { width: 300, height });
				flow.flow();
				flow.destroy();
				return queries.map((query) => query.result);
			} finally {
				Fragmenter.handlers = original;
			}
		},
		{ height, style, prefix, queries },
	);
}

test.describe("findBreakBefore", () => {
	test("ends before the anchor's line", async ({ page }) => {
		const results = await findBreaks(page, {
			height: 400,
			queries: [
				{ page: 0, anchor: "s5", boundary: "line" },
				{ page: 0, anchor: "s2", boundary: "line" },
			],
		});
		expect(results).toEqual([100, 40]);
	});

	test("keeps widows after and orphans before the break", async ({ page }) => {
		const results = await findBreaks(page, {
			height: 400,
			style: "widows:3;orphans:2",
			queries: [
				{ page: 0, anchor: "s9", boundary: "line" },
				{ page: 0, anchor: "s1", boundary: "line" },
				{ page: 0, anchor: "s0", boundary: "line" },
			],
		});
		expect(results).toEqual([140, 0, 0]);
	});

	test("ends before the containing block", async ({ page }) => {
		const results = await findBreaks(page, {
			height: 400,
			prefix: "<div style=\"height:50px;margin:0\"></div>",
			queries: [{ page: 0, anchor: "s5", boundary: "block" }],
		});
		expect(results).toEqual([50]);
	});

	test("counts lines from the continuation offset", async ({ page }) => {
		const results = await findBreaks(page, {
			height: 100,
			style: "widows:2;orphans:2",
			queries: [{ page: 1, anchor: "s8", boundary: "line" }],
		});
		expect(results).toEqual([60]);
	});

	test("ends before the line an anchor box wraps onto", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { findBreakBefore } = await import("/src/fragmentation.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			let extent = null;
			class Probe extends LayoutHandler {
				afterFragmentLayout({ fragment, breakToken }) {
					const anchor = fragment.childFragments[0].node.element.querySelector("#anchor");
					extent ??= findBreakBefore({ fragment, anchor, breakToken, boundary: "line" });
					return null;
				}
			}
			const original = Fragmenter.handlers;
			Fragmenter.handlers = [...original, Probe];
			try {
				const template = document.createElement("template");
				// Nine 12px glyphs fill the 110px line, so the box starts line 3.
				template.innerHTML = '<p style="margin:0;font:20px/20px monospace;orphans:1;widows:1">L1<br>L2<br>BBBBBBBBB <span id="anchor" style="display:inline-block;width:12px;height:10px"></span>tail<br>L5</p>';
				const flow = new Fragmenter(template.content, { width: 110, height: 400 });
				flow.flow();
				flow.destroy();
				return extent;
			} finally {
				Fragmenter.handlers = original;
			}
		});
		expect(result).toBe(60);
	});

	test("returns null for an anchor outside the fragment and rejects unknown boundaries", async ({ page }) => {
		const results = await findBreaks(page, {
			height: 400,
			queries: [{ page: 0, anchor: "missing", boundary: "line" }],
		});
		expect(results).toEqual([null]);

		const message = await page.evaluate(async () => {
			const { findBreakBefore } = await import("/src/fragmentation.js");
			try {
				findBreakBefore({ fragment: null, anchor: null, breakToken: null, boundary: "auto" });
				return null;
			} catch (error) {
				return `${error.name}: ${error.message}`;
			}
		});
		expect(message).toBe("TypeError: Unknown break boundary: auto");
	});
});
