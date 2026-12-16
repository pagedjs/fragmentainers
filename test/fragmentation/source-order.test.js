import { test, expect } from "../browser-fixture.js";

/**
 * Install a module on window that lays out markup with a capture handler
 * appended, so tests read `context.sourceOrder` the way handlers do.
 */
async function installHarness(page) {
	await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
		const { LayoutHandler } = await import("/src/handlers/handler.js");
		window.sourceOrderHarness = (html, { height = 200, extra = [] } = {}) => {
			let context = null;
			class Capture extends LayoutHandler {
				init() {
					context = this.context;
				}
			}
			const template = document.createElement("template");
			template.innerHTML = html;
			const content = template.content;
			const byId = (id) => content.getElementById(id);
			const original = Fragmenter.handlers;
			Fragmenter.handlers = [...original, ...extra, Capture];
			const flow = new Fragmenter(content, { width: 300, height });
			return {
				flow,
				byId,
				run(fn) {
					try {
						return fn(flow.flow().fragments, () => context.sourceOrder);
					} finally {
						Fragmenter.handlers = original;
						flow.destroy();
					}
				},
			};
		};
	});
}

test.describe("context.sourceOrder", () => {
	test.beforeEach(async ({ page }) => {
		await installHarness(page);
	});

	test("orders nodes across a forced break between segments", async ({ page }) => {
		const result = await page.evaluate(() => {
			const harness = window.sourceOrderHarness(`
				<p id="a" style="margin:0;height:20px"><span id="callA">a</span></p>
				<p id="b" style="margin:0;height:20px;break-before:page"><span id="callB">b</span></p>
				<p id="c" style="margin:0;height:20px">c</p>`);
			const ids = ["a", "callA", "b", "callB", "c"];
			const nodes = Object.fromEntries(ids.map((id) => [id, harness.byId(id)]));
			return harness.run((fragments, order) => {
				const boundary = order().boundary(fragments[0].breakToken);
				return {
					pages: fragments.length,
					none: order().boundary(null),
					node: boundary.node?.id,
					after: ids.filter((id) => boundary.isAtOrAfter(nodes[id])),
				};
			});
		});
		expect(result).toEqual({ pages: 2, none: null, node: "b", after: ["b", "callB", "c"] });
	});

	test("splits inline content at the token's text offset", async ({ page }) => {
		const result = await page.evaluate(() => {
			const lines = Array.from({ length: 10 }, (_, i) => `<span id="s${i}">line ${i}</span>`).join("<br>");
			const harness = window.sourceOrderHarness(
				`<div id="outer"><p id="p" style="margin:0;line-height:20px;orphans:1;widows:1">${lines}</p></div>`,
				{ height: 100 },
			);
			const spans = Array.from({ length: 10 }, (_, i) => harness.byId(`s${i}`));
			const paragraph = harness.byId("p");
			const outer = harness.byId("outer");
			return harness.run((fragments, order) => {
				const boundary = order().boundary(fragments[0].breakToken);
				return {
					after: spans.flatMap((span, i) => (boundary.isAtOrAfter(span) ? [i] : [])),
					ancestors: [boundary.isAtOrAfter(paragraph), boundary.isAtOrAfter(outer)],
				};
			});
		});
		expect(result).toEqual({ after: [5, 6, 7, 8, 9], ancestors: [false, false] });
	});

	test("places a completed box's descendants before the boundary", async ({ page }) => {
		const result = await page.evaluate(() => {
			const harness = window.sourceOrderHarness(
				`<div id="box" style="margin:0;height:180px"><p id="inner" style="margin:0;height:20px">x</p></div>
				<p id="next" style="margin:0;height:20px">y</p>`,
				{ height: 100 },
			);
			const [box, inner, next] = ["box", "inner", "next"].map(harness.byId);
			return harness.run((fragments, order) => {
				const boundary = order().boundary(fragments[0].breakToken);
				return {
					token: (({ hasSeenAllChildren, isAtBlockEnd, childBreakTokens }) => ({ hasSeenAllChildren, isAtBlockEnd, children: childBreakTokens.length }))(fragments[0].breakToken.childBreakTokens[0]),
					box: boundary.isAtOrAfter(box),
					inner: boundary.isAtOrAfter(inner),
					next: boundary.isAtOrAfter(next),
				};
			});
		});
		expect(result).toEqual({
			token: { hasSeenAllChildren: true, isAtBlockEnd: false, children: 0 },
			box: false,
			inner: false,
			next: true,
		});
	});

	test("indexes nodes a later handler inserts and resolves unindexed nodes by tree position", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { LayoutHandler } = await import("/src/handlers/handler.js");
			let inserted = null;
			class Inserter extends LayoutHandler {
				prepareContent({ content }) {
					inserted = document.createElement("span");
					content.getElementById("b").prepend(inserted);
				}
			}
			const harness = window.sourceOrderHarness(
				`<p id="a" style="margin:0;height:20px">a</p>
				<p id="b" style="margin:0;height:20px;break-before:page">b</p>`,
				{ extra: [Inserter] },
			);
			const a = harness.byId("a");
			return harness.run((fragments, order) => {
				const boundary = order().boundary(fragments[0].breakToken);
				// Appended after indexing, so it sits just after a's text.
				const late = document.createElement("frag-pseudo");
				a.append(late);
				let orphan;
				try {
					boundary.isAtOrAfter(document.createElement("span"));
					orphan = "no error";
				} catch (error) {
					orphan = error.message;
				}
				return { inserted: boundary.isAtOrAfter(inserted), late: boundary.isAtOrAfter(late), orphan };
			});
		});
		expect(result).toEqual({ inserted: true, late: false, orphan: "Node is outside the source order" });
	});

	test("reindexes author edits on reflow", async ({ page }) => {
		const result = await page.evaluate(() => {
			const harness = window.sourceOrderHarness(
				`<p id="a" style="margin:0;height:20px">a</p>
				<p id="b" style="margin:0;height:20px;break-before:page">b</p>`,
			);
			const a = harness.byId("a");
			return harness.run((initial, order) => {
				const before = order();
				// No indexed node precedes it, so only a fresh index can place it.
				const added = document.createElement("p");
				a.before(added);
				const fragments = harness.flow.reflow(0).fragments;
				const boundary = order().boundary(fragments[0].breakToken);
				return {
					pages: fragments.length,
					rebuilt: order() !== before,
					added: boundary.isAtOrAfter(added),
					position: order().position(added) < order().position(a),
				};
			});
		});
		expect(result).toEqual({ pages: 2, rebuilt: true, added: false, position: true });
	});
});
