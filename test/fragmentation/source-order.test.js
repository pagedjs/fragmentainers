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

	// Three 60px blocks in a 100px fragmentainer: the flow breaks inside the
	// second block and finishes on the next page.
	const TALL = '<div id="t1" style="height:60px"></div><div id="t2" style="height:60px"></div><div id="t3" style="height:60px"></div>';

	/**
	 * Per fragmentainer, the ids that start between its two boundaries (the
	 * documented way to ask what a fragmentainer holds), the id its break
	 * token resumes at, and the fragmentainers `locate()` finds `#call` in.
	 */
	async function boundaries(page, html) {
		return page.evaluate(async (source) => {
			const { locate } = await import("/src/fragmentation.js");
			const harness = window.sourceOrderHarness(source, { height: 100 });
			const call = harness.byId("call");
			const marked = [...call.getRootNode().querySelectorAll("[id]")];
			return harness.run((fragments, order) => {
				const ends = fragments.map((fragment) => order().boundary(fragment.breakToken));
				return {
					starts: fragments.map((fragment, index) => {
						const start = ends[index - 1];
						const end = ends[index];
						return marked
							.filter((el) => (!start || start.isAtOrAfter(el)) && !end?.isAtOrAfter(el))
							.map((el) => el.id)
							.join(" ");
					}),
					resumes: ends.map((end) => end?.node?.id ?? null),
					located: locate(fragments, call).map((location) => location.index),
				};
			});
		}, html);
	}

	test("places a finished table cell before a break inside the cell ahead of it", async ({ page }) => {
		const result = await boundaries(
			page,
			`<table style="border-collapse:collapse;width:300px">
				<tr id="row"><td id="tall" style="padding:0">${TALL}</td><td id="short" style="padding:0"><span id="call">c</span></td></tr>
				<tr id="next"><td style="padding:0">n</td><td style="padding:0">n</td></tr>
			</table>`,
		);
		expect(result).toEqual({
			starts: ["row tall t1 t2 short call", "t3 next"],
			resumes: ["t2", null],
			located: [0],
		});
	});

	test("places a finished table cell before a break inside the cell behind it", async ({ page }) => {
		const result = await boundaries(
			page,
			`<table style="border-collapse:collapse;width:300px">
				<tr id="row"><td id="short" style="padding:0"><span id="call">c</span></td><td id="tall" style="padding:0">${TALL}</td></tr>
			</table>`,
		);
		expect(result).toEqual({
			starts: ["row short call tall t1 t2", "t3"],
			resumes: ["t2", null],
			located: [0],
		});
	});

	test("resumes each table cell at its own break", async ({ page }) => {
		const result = await boundaries(
			page,
			`<table style="border-collapse:collapse;width:300px">
				<tr id="row">
					<td id="tall" style="padding:0">${TALL}</td>
					<td id="other" style="padding:0">
						<div id="o1" style="height:80px"></div>
						<div id="o2" style="height:80px"><span id="call">c</span></div>
						<div id="o3" style="height:20px"></div>
					</td>
				</tr>
			</table>`,
		);
		// o2 is sliced at the break: it starts on the first page and both hold it.
		expect(result).toEqual({
			starts: ["row tall t1 t2 other o1 o2 call", "t3 o3"],
			resumes: ["t2", null],
			located: [0, 1],
		});
	});

	test("places a finished flex item before a break inside the item ahead of it", async ({ page }) => {
		const result = await boundaries(
			page,
			`<div id="row" style="display:flex">
				<div id="tall" style="width:150px">${TALL}</div>
				<div id="short" style="width:150px"><span id="call">c</span></div>
			</div>
			<p id="after" style="margin:0;height:10px"></p>`,
		);
		expect(result).toEqual({
			starts: ["row tall t1 t2 short call", "t3 after"],
			resumes: ["t2", null],
			located: [0],
		});
	});

	test("orders the lines of a wrapping flex container around the one that broke", async ({ page }) => {
		const item = (id, content = "") => `<div id="${id}" style="width:150px;height:60px">${content}</div>`;
		const result = await boundaries(
			page,
			`<div id="row" style="display:flex;flex-wrap:wrap">
				${item("a1")}${item("a2")}
				${item("b1")}${item("b2", '<span id="call">c</span>')}
				${item("c1")}${item("c2")}
			</div>`,
		);
		// The second line is sliced at the break, so both of its items started.
		expect(result.starts.slice(0, 2)).toEqual(["row a1 a2 b1 b2 call", "c1 c2"]);
		expect(result.resumes[0]).toBe("b1");
	});

	for (const [name, container, placed] of [
		["flex lines", "display:flex;flex-wrap:wrap", () => ""],
		["grid rows", "display:grid;grid-template-columns:150px 150px", (row) => `grid-row:${row};`],
	]) {
		test(`resumes at the next line of a break between ${name}`, async ({ page }) => {
			const item = (id, row, content = "") =>
				`<div id="${id}" style="${placed(row)}width:150px;height:50px;break-inside:avoid">${content}</div>`;
			const result = await boundaries(
				page,
				`<div id="row" style="${container}">
					${item("a1", 1)}${item("a2", 1, '<span id="call">c</span>')}
					${item("b1", 2)}${item("b2", 2)}
					${item("c1", 3)}${item("c2", 3)}
				</div>
				<p id="after" style="margin:0;height:10px"></p>`,
			);
			expect(result).toEqual({
				starts: ["row a1 a2 call b1 b2", "c1 c2 after"],
				resumes: ["c1", null],
				located: [0],
			});
		});
	}

	test("places content laid out beside an overflowing box before the boundary", async ({ page }) => {
		const result = await boundaries(
			page,
			`<div id="box" style="height:40px">${TALL}</div>
			<p id="beside" style="margin:0;height:20px"><span id="call">c</span></p>
			<p id="last" style="margin:0;height:20px">x</p>`,
		);
		expect(result).toEqual({
			starts: ["box t1 t2 beside call last", "t3"],
			resumes: ["t2", null],
			located: [0],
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

	test("orders a node inserted after an overflowing box by the flow beside the box", async ({ page }) => {
		const result = await page.evaluate((tall) => {
			const harness = window.sourceOrderHarness(
				`<div id="box" style="height:40px">${tall}</div><p id="beside" style="margin:0;height:20px">x</p>`,
				{ height: 100 },
			);
			const box = harness.byId("box");
			const beside = harness.byId("beside");
			return harness.run((fragments, order) => {
				const boundary = order().boundary(fragments[0].breakToken);
				// Both sit half a step past the box's last indexed descendant.
				const inside = document.createElement("frag-pseudo");
				box.append(inside);
				const sibling = document.createElement("span");
				box.after(sibling);
				return {
					resumes: boundary.node?.id,
					inside: boundary.isAtOrAfter(inside),
					sibling: boundary.isAtOrAfter(sibling),
					beside: boundary.isAtOrAfter(beside),
				};
			});
		}, TALL);
		// The box's overflow continues past the break; the flow beside it,
		// which holds the sibling, finished on the first page.
		expect(result).toEqual({ resumes: "t2", inside: true, sibling: false, beside: false });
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

	test("orders a table's groups as they are laid out", async ({ page }) => {
		const result = await page.evaluate(() => {
			const row = (id) => `<tr><td style="padding:0"><div id="${id}" style="height:50px">${id}</div></td></tr>`;
			const harness = window.sourceOrderHarness(
				`<table style="border-spacing:0"><tfoot>${row("foot")}</tfoot><tbody>${row("a")}${row("b")}</tbody></table>`,
				{ height: 100 },
			);
			const ids = ["foot", "a", "b"];
			const nodes = ids.map((id) => harness.byId(id));
			return harness.run((fragments, order) => {
				const boundary = order().boundary(fragments[0].breakToken);
				return ids.filter((id, i) => boundary.isAtOrAfter(nodes[i]));
			});
		});
		expect(result).toEqual(["foot"]);
	});
});
