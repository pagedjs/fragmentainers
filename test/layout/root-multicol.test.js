import { test, expect } from "../browser-fixture.js";

for (const count of ["auto", "1", "2"]) {
	test(`composes and resumes a root with column-count:${count}`, async ({ page }) => {
		const result = await page.evaluate(async (count) => {
			const { Fragmenter, PageResolver } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				@page { size: 300px 100px; margin: 10px; }
				body { margin: 0; column-count: ${count}; column-gap: 20px; }
				p { margin: 0; font: 14px/20px monospace; }
				p::before { content: "X"; }
			`);
			const source = document.createElement("template");
			source.innerHTML = Array.from({ length: 13 }, (_, i) => `<p data-row="${i}">Row ${i}</p>`).join("");
			const flow = new Fragmenter(source.content, {
				resolver: PageResolver.fromStyleSheets([sheet]), styles: [sheet],
			});
			const pages = [...flow];
			pages.forEach((el) => {
				el.style.width = "280px";
				el.style.height = "80px";
				document.body.append(el);
			});
			await new Promise((resolve) => requestAnimationFrame(resolve));
			const rows = pages.flatMap((el) => [...el.querySelectorAll("p")].map((row) => ({
				id: row.dataset.row,
				text: row.textContent.replace(/^X/, ""),
				width: row.getBoundingClientRect().width,
			})));
			const complete = flow.fragments.at(-1).breakToken === null;
			const pageCount = pages.length;
			flow.destroy();
			return { rows, complete, pageCount };
		}, count);
		expect(result.pageCount).toBeGreaterThan(1);
		expect(result.complete).toBe(true);
		expect(result.rows.map((row) => row.id)).toEqual(Array.from({ length: 13 }, (_, i) => String(i)));
		for (let i = 0; i < result.rows.length; i++) {
			expect(result.rows[i].text).toBe(`Row ${i}`);
			expect(result.rows[i].width).toBeCloseTo(count === "2" ? 130 : 280, 0);
		}
	});
}

test("steps through forced breaks beside a box that overflows them", async ({ page }) => {
	const pages = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			@page { size: 300px 100px; margin: 0; }
			body { margin: 0; column-count: 1; }
			section { height: 20px; }
			p { height: 100px; margin: 0; }
			.break { break-before: page; }
		`);
		const source = document.createElement("template");
		source.innerHTML = `
			<section><p>1</p><p>2</p><p>3</p></section>
			<p class="break">A</p>
			<p class="break">B</p>
		`;
		const flow = new Fragmenter(source.content, { styles: [sheet] });
		const pages = [...flow].map((el) => [...el.querySelectorAll("p")].map((p) => p.textContent).join(" "));
		flow.destroy();
		return pages;
	});
	expect(pages).toEqual(["1", "2 A", "3 B"]);
});

test("keeps multicol column flows transparent during composition", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragment } = await import("/src/fragmentation/fragment.js");
		const { ColumnFlow } = await import("/src/layout/column-flow.js");
		const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
		const source = document.createElement("div");
		source.innerHTML = "<p data-column-flow-child>Child content</p>";
		document.body.append(source);

		const child = new Fragment(new ElementLayoutNode(source.firstElementChild), 20);
		const columnFlow = new Fragment(
			new ColumnFlow(new ElementLayoutNode(source)),
			20,
			[child],
		);
		const root = new Fragment(null, 20, [columnFlow]);
		const content = root.build(null);
		const composed = content.querySelector("[data-column-flow-child]");
		source.remove();
		return composed?.textContent;
	});

	expect(result).toBe("Child content");
});
