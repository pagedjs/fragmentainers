import { test, expect } from "../browser-fixture.js";

for (const [selector, expected, value = "auto"] of [
	["", ["H1F", "H2F", "H3F"]],
	["thead", ["H1F", "23F"]],
	["tfoot", ["H12", "H3F"]],
	["thead, tfoot", ["H12", "3F"]],
	["thead, tfoot", ["H1F", "H2F", "H3F"], "avoid-page"],
]) {
	test(`table repetition with ${selector ? `break-inside: ${value} on ${selector}` : "page defaults"}`, async ({ page }) => {
		const pages = await page.evaluate(async ([selector, value]) => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				table { border-spacing: 0; }
				td { padding: 0; height: 20px; }
				tbody tr { break-inside: avoid; }
				td div { height: 40px; break-inside: avoid; }
				${selector ? selector + ` { break-inside: ${value}; }` : ""}
			`);
			const template = document.createElement("template");
			template.innerHTML = `<table>
				<thead><tr><td>H</td></tr></thead>
				<tbody>${[1, 2, 3].map((n) => `<tr><td><div>${n}</div></td></tr>`).join("")}</tbody>
				<tfoot><tr><td>F</td></tr></tfoot>
			</table>`;
			const flow = new Fragmenter(template.content, {
				width: 200, height: 100, type: "page", styles: [sheet], handlers: () => [],
			});
			try {
				return [...flow].map((el) => el.textContent.replace(/\s/g, ""));
			} finally {
				flow.destroy();
			}
		}, [selector, value]);
		expect(pages).toEqual(expected);
	});
}

test("repeats a header in page spaces from a custom resolver", async ({ page }) => {
	const pages = await page.evaluate(async () => {
		const { ConstraintSpace, Fragmenter } = await import("/src/index.js");
		const template = document.createElement("template");
		template.innerHTML = `<table>
			<thead><tr><td>H</td></tr></thead>
			<tbody>${[1, 2].map((n) => `<tr><td><div style="height: 60px">${n}</div></td></tr>`).join("")}</tbody>
		</table>`;
		const constraintSpace = new ConstraintSpace({
			availableInlineSize: 200, availableBlockSize: 100, fragmentainerBlockSize: 100, blockFragmentationType: "page",
		});
		const contentArea = { inlineSize: 200, blockSize: 100 };
		const resolver = { resolve: () => ({ contentArea, toConstraintSpace: () => constraintSpace }) };
		const flow = new Fragmenter(template.content, { resolver, handlers: () => [] });
		try {
			return [...flow].map((el) => el.textContent.replace(/\s/g, ""));
		} finally {
			flow.destroy();
		}
	});
	expect(pages).toEqual(["H1", "H2"]);
});

test("groups made with display repeat only with break-inside: avoid", async ({ page }) => {
	const roles = await page.evaluate(async () => {
		const { ElementLayoutNode } = await import("/src/layout.js");
		const roles = (style) => {
			const table = document.createElement("table");
			table.innerHTML = `<tbody style="display: table-header-group; ${style}"></tbody>
				<tbody style="display: table-footer-group; ${style}"></tbody>`;
			document.body.append(table);
			return new ElementLayoutNode(table).children.map((child) => child.repeatOnBreak);
		};
		return [roles(""), roles("break-inside: avoid")];
	});
	expect(roles).toEqual([["none", "none"], ["header", "footer"]]);
});

test("resumes a split header without adding another copy", async ({ page }) => {
	const headerFragments = await page.evaluate(async () => {
		const { ConstraintSpace, BlockBreakToken } = await import("/src/index.js");
		const { layoutNode } = await import("/src/layout.js");
		const { blockNode, tableNode, tableHeaderNode } = await import("/test/fixtures/nodes.js");
		const header = tableHeaderNode({ children: [blockNode({ blockSize: 20 })] });
		const table = tableNode({ children: [header, blockNode({ blockSize: 40 })] });
		const token = new BlockBreakToken(table);
		token.childBreakTokens = [new BlockBreakToken(header)];
		const space = new ConstraintSpace({
			blockFragmentationType: "page", fragmentainerBlockSize: 200, availableInlineSize: 300,
		});
		const { fragment } = layoutNode(table, space, token);
		return fragment.childFragments.filter((child) => child.node === header).map((child) => child.isRepeated);
	});
	expect(headerFragments).toEqual([false]);
});
