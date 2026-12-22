import { test, expect } from "../browser-fixture.js";

async function paginate(page, html) {
	return page.evaluate(async (html) => {
		const { Fragmenter } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("ul, p { margin: 0; font: 16px/20px monospace; }");
		const template = document.createElement("template");
		template.innerHTML = html;
		const flow = new Fragmenter(template.content, { width: 200, height: 80, styles: [sheet] });
		const pages = [...flow];
		document.body.append(...pages);
		const items = pages.map((el) => Array.from(el.querySelectorAll("li"), (li) => ({
			anchor: !!li.querySelector("#target"),
			marker: getComputedStyle(li).listStyleType,
			text: li.textContent,
		})));
		flow.destroy();
		return items;
	}, html);
}

test("a list marker and empty anchor stay with the first line", async ({ page }) => {
	const pages = await paginate(page, `
		<div style="height: 70px"></div>
		<ul><li><a id="target"></a><p>A<br>B<br>C<br>D<br>E<br>F</p></li></ul>`);

	expect(pages).toEqual([
		[],
		[{ anchor: true, marker: "disc", text: "ABCD" }],
		[{ anchor: false, marker: "none", text: "EF" }],
	]);
});

test("breaking before an item respects break-inside on the list", async ({ page }) => {
	const pages = await paginate(page, `
		<div style="height: 50px"></div>
		<ul style="break-inside: avoid">
			<li>A</li>
			<li><a id="target"></a><p>B</p></li>
		</ul>`);

	expect(pages.map((items) => items.map((item) => item.text))).toEqual([[], ["A", "B"]]);
});
