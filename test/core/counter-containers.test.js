import { test, expect } from "../browser-fixture.js";

/** The value counter `n` has at the end of each page of `html`. */
async function countedByPage(page, html, css) {
	return page.evaluate(
		async ({ html, css }) => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				@page { size: 300px 100px; margin: 0; }
				* { margin: 0; padding: 0; }
				p, li, th, td { font: 10px/30px monospace; }
				table { border-spacing: 0; }
				main { counter-reset: n; }
				${css}
			`);
			const template = document.createElement("template");
			template.innerHTML = `<main>${html}</main>`;
			const flow = new Fragmenter(template.content, { styles: [sheet] });
			flow.flow();
			return flow.fragments.map((fragment) => fragment.counterState.value("n"));
		},
		{ html, css },
	);
}

test.describe("Counter operations of boxes laid out in rows and columns", () => {
	test("a grid counts once, whatever its number of rows", async ({ page }) => {
		const html = `<div>${"<p>x</p>".repeat(5)}</div>`;
		expect(await countedByPage(page, html, "div { display: grid; counter-increment: n; }")).toEqual([1, 1]);
	});

	test("a wrapping flexbox counts once, whatever its number of lines", async ({ page }) => {
		const html = `<div>${"<p>x</p>".repeat(6)}</div>`;
		const css = "div { display: flex; flex-wrap: wrap; counter-increment: n; } p { width: 100px; }";
		expect(await countedByPage(page, html, css)).toEqual([1]);
	});

	test("a list split over columns counts once", async ({ page }) => {
		const html = `<div><ol>${"<li>x</li>".repeat(8)}</ol></div>`;
		const css = "div { columns: 2; column-fill: auto; } ol { counter-increment: n; }";
		expect(await countedByPage(page, html, css)).toEqual([1, 1]);
	});

	test("a repeated table header counts once", async ({ page }) => {
		const html = `<table><thead><tr><th>h</th></tr></thead>${"<tr><td>x</td></tr>".repeat(4)}</table>`;
		expect(await countedByPage(page, html, "th { counter-increment: n; }")).toEqual([1, 1]);
	});
});

test("elements inside an svg count", async ({ page }) => {
	const html = `<p><svg width="10" height="10"><g><path /></g></svg></p>${"<p>x</p>".repeat(3)}`;
	expect(await countedByPage(page, html, "g, path { counter-increment: n; }")).toEqual([2, 2]);
});
