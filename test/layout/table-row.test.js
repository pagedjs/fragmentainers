import { test, expect } from "../browser-fixture.js";

test.describe("Phase 6: Parallel flows (table row)", () => {
	test("lays out a table row where all cells fit", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator } = await import("/src/layout/layout-driver.js");
			const { TableRowAlgorithm } = await import("/src/algorithms/table-row.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<table style="margin:0;padding:0;border-collapse:collapse;border-spacing:0">
        <tbody style="margin:0;padding:0">
          <tr style="margin:0;padding:0">
            <td style="margin:0;padding:0"><div style="height:50px;margin:0;padding:0"></div></td>
            <td style="margin:0;padding:0"><div style="height:80px;margin:0;padding:0"></div></td>
            <td style="margin:0;padding:0"><div style="height:30px;margin:0;padding:0"></div></td>
          </tr>
        </tbody>
      </table>`;
			document.body.appendChild(container);

			const tableNode = new ElementLayoutNode(container.firstElementChild);
			// table -> tbody -> tr
			const tbodyNode = tableNode.children[0];
			const rowNode = tbodyNode.children[0];

			const space = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				blockFragmentationType: "page",
			});
			const result = runLayoutGenerator(new TableRowAlgorithm(rowNode, space, null));

			const out = {
				blockSize: result.fragment.blockSize,
				childCount: result.fragment.childFragments.length,
				breakToken: result.breakToken,
			};

			container.remove();
			return out;
		});

		expect(result.blockSize).toBe(80);
		expect(result.childCount).toBe(3);
		expect(result.breakToken).toBe(null);
	});

	test("a last-resort retry shares fresh float state across its cells", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator } = await import("/src/layout/layout-driver.js");
			const { TableRowAlgorithm } = await import("/src/algorithms/table-row.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FlowContext } = await import("/src/fragmentation/flow-context.js");
			const { BlockBreakToken } = await import("/src/fragmentation/tokens.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const log = [];
			class Move extends LayoutHandler {
				layoutNode({ node, constraintSpace }) {
					const { floatContext, isLastResort } = constraintSpace;
					log.push([node.debugName, isLastResort, floatContext.delta]);
					floatContext.delta = node.blockSize;
					if (!isLastResort) return { fragment: null, breakToken: BlockBreakToken.createBreakBefore(node) };
				}
				discardLayout({ node }) {
					log.push(["discard", node.debugName]);
				}
			}
			const row = blockNode({
				context: new FlowContext({ handlerClasses: [Move] }),
				children: [blockNode({ debugName: "a", blockSize: 20 }), blockNode({ debugName: "b", blockSize: 30 })],
			});
			const space = new ConstraintSpace({
				availableInlineSize: 200,
				fragmentainerBlockSize: 100,
				blockFragmentationType: "page",
				isBreakBeforeTaken: true,
				floatContext: { delta: 5, ends: [], pushedSides: new Set() },
			});
			const { fragment, breakToken } = runLayoutGenerator(new TableRowAlgorithm(row, space, null));
			return { log, sizes: fragment.childFragments.map((cell) => cell.blockSize), breakToken };
		});
		expect(result).toEqual({
			log: [
				["a", false, null], ["b", false, 20],
				["discard", "a"], ["discard", "b"],
				["a", true, null], ["b", true, 20],
			],
			sizes: [20, 30],
			breakToken: null,
		});
	});

	test("all cells get break tokens when any cell overflows", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator } = await import("/src/layout/layout-driver.js");
			const { TableRowAlgorithm } = await import("/src/algorithms/table-row.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<table style="margin:0;padding:0;border-collapse:collapse;border-spacing:0">
        <tbody style="margin:0;padding:0">
          <tr style="margin:0;padding:0">
            <td style="margin:0;padding:0"><div style="height:100px;margin:0;padding:0"></div></td>
            <td style="margin:0;padding:0"><div style="height:300px;margin:0;padding:0"></div></td>
            <td style="margin:0;padding:0"><div style="height:50px;margin:0;padding:0"></div></td>
          </tr>
        </tbody>
      </table>`;
			document.body.appendChild(container);

			const tableNode = new ElementLayoutNode(container.firstElementChild);
			const tbodyNode = tableNode.children[0];
			const rowNode = tbodyNode.children[0];

			const space = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 200,
				fragmentainerBlockSize: 200,
				blockFragmentationType: "page",
			});
			const result = runLayoutGenerator(new TableRowAlgorithm(rowNode, space, null));

			const tokenA = result.breakToken.childBreakTokens[0];
			const tokenB = result.breakToken.childBreakTokens[1];
			const tokenC = result.breakToken.childBreakTokens[2];

			const out = {
				hasBreakToken: !!result.breakToken,
				childBreakTokenCount: result.breakToken.childBreakTokens.length,
				algorithmDataType: result.breakToken.algorithmData.type,
				tokenAIsAtBlockEnd: tokenA.isAtBlockEnd,
				tokenAHasSeenAllChildren: tokenA.hasSeenAllChildren,
				tokenCIsAtBlockEnd: tokenC.isAtBlockEnd,
				tokenBIsAtBlockEnd: tokenB.isAtBlockEnd,
				tokenBConsumedPositive: tokenB.consumedBlockSize > 0,
			};

			container.remove();
			return out;
		});

		expect(result.hasBreakToken).toBe(true);
		expect(result.childBreakTokenCount).toBe(3);
		expect(result.algorithmDataType).toBe("TableRowData");
		expect(result.tokenAIsAtBlockEnd).toBe(true);
		expect(result.tokenAHasSeenAllChildren).toBe(true);
		expect(result.tokenCIsAtBlockEnd).toBe(true);
		expect(result.tokenBIsAtBlockEnd).toBe(false);
		expect(result.tokenBConsumedPositive).toBe(true);
	});

	test("resumes correctly with completed cells producing zero-height fragments", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <table style="margin:0;padding:0;border-collapse:collapse;border-spacing:0">
          <tbody style="margin:0;padding:0">
            <tr style="margin:0;padding:0">
              <td style="margin:0;padding:0"><div style="height:100px;margin:0;padding:0"></div></td>
              <td style="margin:0;padding:0"><div style="height:300px;margin:0;padding:0"></div></td>
              <td style="margin:0;padding:0"><div style="height:50px;margin:0;padding:0"></div></td>
            </tr>
          </tbody>
        </table>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const out = {
				pageCount: pages.length,
				p0BlockSize: pages[0].blockSize,
				p1BlockSizePositive: pages[1].blockSize > 0,
				p1BreakToken: pages[1].breakToken,
			};

			container.remove();
			return out;
		});

		expect(result.pageCount).toBeGreaterThanOrEqual(2);
		expect(result.p0BlockSize).toBeGreaterThan(0);
		expect(result.p1BlockSizePositive).toBe(true);
		expect(result.p1BreakToken).toBe(null);
	});

	test("row height is driven by tallest cell", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator } = await import("/src/layout/layout-driver.js");
			const { TableRowAlgorithm } = await import("/src/algorithms/table-row.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<table style="margin:0;padding:0;border-collapse:collapse;border-spacing:0">
        <tbody style="margin:0;padding:0">
          <tr style="margin:0;padding:0">
            <td style="margin:0;padding:0"><div style="height:20px;margin:0;padding:0"></div></td>
            <td style="margin:0;padding:0"><div style="height:150px;margin:0;padding:0"></div></td>
          </tr>
        </tbody>
      </table>`;
			document.body.appendChild(container);

			const tableNode = new ElementLayoutNode(container.firstElementChild);
			const tbodyNode = tableNode.children[0];
			const rowNode = tbodyNode.children[0];

			const space = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				blockFragmentationType: "page",
			});
			const result = runLayoutGenerator(new TableRowAlgorithm(rowNode, space, null));

			container.remove();
			return { blockSize: result.fragment.blockSize };
		});

		expect(result.blockSize).toBe(150);
	});
});

test.describe("Completed cell rendering across pages", () => {
	test("a short cell's text is not re-rendered on the row's continuation", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");

			const template = document.createElement("template");
			template.innerHTML = `<div style="margin:0;padding:0">
				<table style="margin:0;padding:0;border-collapse:collapse;border-spacing:0">
					<tbody style="margin:0;padding:0">
						<tr style="margin:0;padding:0">
							<td style="margin:0;padding:0;vertical-align:top">SHORTCELL</td>
							<td style="margin:0;padding:0;vertical-align:top"><div style="height:300px;margin:0;padding:0"></div></td>
						</tr>
					</tbody>
				</table>
			</div>`;

			const layout = new Fragmenter(template.content, {
				constraintSpace: new ConstraintSpace({
					availableInlineSize: 400,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: FRAGMENTATION_PAGE,
				}),
			});

			const elements = [...layout];
			let occurrences = 0;
			for (const el of elements) {
				document.body.appendChild(el);
				occurrences += (el.textContent.match(/SHORTCELL/g) || []).length;
				el.remove();
			}
			layout.destroy();
			return { pages: elements.length, occurrences };
		});

		expect(result.pages).toBeGreaterThan(1);
		expect(result.occurrences).toBe(1);
	});
});

/**
 * Break a document with collapsed table borders over pages.
 *
 * @param {import("@playwright/test").Page} page
 * @param {{ css: string, html: string, pageSize: number }} content
 * @returns {Promise<Array<{ rows: number, tableSize: number, text: string }>>}
 */
function collapsedPages(page, content) {
	return page.evaluate(async ({ css, html, pageSize }) => {
		const { Fragmenter, ConstraintSpace } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			table { border-collapse: collapse; }
			p { margin: 0; font: 10px/20px monospace; }
			td { padding: 0; }
			${css}
		`);
		const template = document.createElement("template");
		template.innerHTML = html;
		const constraintSpace = new ConstraintSpace({
			availableInlineSize: 200,
			availableBlockSize: pageSize,
			fragmentainerBlockSize: pageSize,
			blockFragmentationType: "page",
		});
		const flow = new Fragmenter(template.content, { constraintSpace, styles: [sheet] });
		const pages = [...flow].map((el) => {
			document.body.append(el);
			return {
				rows: el.querySelectorAll("tr").length,
				tableSize: el.querySelector("table")?.getBoundingClientRect().height ?? 0,
				text: el.textContent,
			};
		});
		flow.destroy();
		return pages;
	}, content);
}

test.describe("Tables with collapsed borders", () => {
	// Five rows of 20px and the borders between and around them.
	for (const [label, css, tableSize, pageSize] of [
		["rows share the borders of their cells", "td { border: 4px solid; }", 124, 128],
		["rows make room for the borders between them", "tr { border-bottom: 4px solid; }", 120, 120],
	]) {
		test(label, async ({ page }) => {
			const html = `<table>${"<tr><td><p>x</p></td></tr>".repeat(10)}</table>`;
			const pages = await collapsedPages(page, { css, html, pageSize });
			expect(pages.map(({ rows, tableSize }) => ({ rows, tableSize }))).toEqual([
				{ rows: 5, tableSize },
				{ rows: 5, tableSize },
			]);
		});
	}

	test("the first row on a page has no border from the row before the break", async ({ page }) => {
		const html = `<p>x</p><table>${"<tr><td><p>x</p></td></tr>".repeat(10)}</table>`;
		const pages = await collapsedPages(page, { css: "tr { border-bottom: 4px solid; }", html, pageSize: 120 });
		expect(pages.map(({ rows }) => rows)).toEqual([4, 5, 1]);
	});

	test("what follows starts below the outer halves of the borders", async ({ page }) => {
		const row = "<tr><td><p>row </p></td></tr>";
		const html = `<table><caption><p>caption </p></caption>${row}${row}</table><p>after</p>`;
		const css = "td { border: 8px solid; }";
		// The table takes 84px and the text 20px.
		const fitting = await collapsedPages(page, { css, html, pageSize: 104 });
		expect(fitting.map(({ text }) => text)).toEqual(["caption row row after"]);
		const tooTall = await collapsedPages(page, { css, html, pageSize: 103 });
		expect(tooTall.map(({ text }) => text)).toEqual(["caption row row ", "after"]);
	});
});

test("aligns the cells of a split row to the top", async ({ page }) => {
	const tops = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("table { border-spacing: 0; } td { padding: 0; vertical-align: middle; } p { height: 20px; margin: 0; }");
		const source = document.createElement("template");
		source.innerHTML = `<table>
			<tr><td><p></p></td><td><p></p><p></p><p></p></td></tr>
			<tr><td><p></p></td><td><p></p><p></p><p></p></td></tr>
		</table>`;
		const flow = new Fragmenter(source.content, { width: 300, height: 100, styles: [sheet] });
		const [first] = flow;
		document.body.append(first);
		const tops = [...first.querySelectorAll("td:first-child")].map(
			(cell) => cell.firstElementChild.getBoundingClientRect().top - cell.getBoundingClientRect().top,
		);
		first.remove();
		flow.destroy();
		return tops;
	});
	expect(tops).toEqual([20, 0]);
});

test("rows are counted at their own height", async ({ page }) => {
	const pages = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const styles = new CSSStyleSheet();
		styles.replaceSync(`
			table { border-spacing: 0; }
			tr { height: 30px; }
			td { padding: 0; }
			p { margin: 0; line-height: 20px; }
		`);
		const template = document.createElement("template");
		template.innerHTML = `<table>${"<tr><td><p>x</p></td></tr>".repeat(8)}</table>`;
		const flow = new Fragmenter(template.content, { width: 300, height: 100, styles: [styles], type: "page" });
		const texts = [...flow].map((el) => el.textContent);
		flow.destroy();
		return texts;
	});
	expect(pages).toEqual(["xxx", "xxx", "xx"]);
});

test.describe("Rows sized by the height of their cells", () => {
	// Each page's text and rendered row heights, on pages 100px high.
	const paginate = (page, rowStyle, cellHeight, names, padding = 0) =>
		page.evaluate(async ({ rowStyle, cellHeight, names, padding }) => {
			const { Fragmenter } = await import("/src/index.js");
			const template = document.createElement("template");
			template.innerHTML = `<table style="border-spacing:0">${names.map((name) =>
				`<tr style="${rowStyle}"><td style="padding:${padding}px;height:${cellHeight}px;font:16px/20px Arial">${name}</td></tr>`,
			).join("")}</table>`;
			const flow = new Fragmenter(template.content, { width: 300, height: 100 });
			const pages = [...flow].map((element) => {
				document.body.append(element);
				const rows = [...element.querySelectorAll("tr")];
				const result = [rows.map((row) => row.textContent).join(" "), ...rows.map((row) => row.offsetHeight)];
				element.remove();
				return result;
			});
			flow.destroy();
			return pages;
		}, { rowStyle, cellHeight, names, padding });

	test("move on whole when they avoid breaks or none of their text fits", async ({ page }) => {
		expect(await paginate(page, "break-inside: avoid", 60, ["One", "Two"])).toEqual([["One", 60], ["Two", 60]]);
		expect(await paginate(page, "", 90, ["One", "Two", "Three"])).toEqual([["One", 90], ["Two", 90], ["Three", 90]]);
	});

	test("continue on the next page with the rest of the height", async ({ page }) => {
		expect(await paginate(page, "", 250, ["One"])).toEqual([["One", 100], ["", 100], ["", 50]]);
	});

	test("are as tall as the padding around that height", async ({ page }) => {
		expect(await paginate(page, "break-inside: avoid", 50, ["One", "Two"], 10)).toEqual([["One", 70], ["Two", 70]]);
	});

	test("count the height of the row itself", async ({ page }) => {
		expect(await paginate(page, "break-inside: avoid; height: 60px", 0, ["One", "Two"])).toEqual([["One", 60], ["Two", 60]]);
		expect(await paginate(page, "height: 250px", 0, ["One"])).toEqual([["One", 100], ["", 100], ["", 50]]);
	});
});
