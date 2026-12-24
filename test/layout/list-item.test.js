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

test("an inside marker above a paragraph takes a line on the item's first page", async ({ page }) => {
	const pages = await paginate(page, `
		<ul style="list-style-position: inside">
			<li><p>A</p></li>
			<li><p>B<br>C<br>D<br>E<br>F<br>G<br>H</p></li>
			<li><p style="break-before: page">I</p></li>
		</ul>`);

	expect(pages.map((items) => items.map((item) => item.text))).toEqual([["A"], ["BCD"], ["EFGH"], ["I"]]);
});

test("items keep their numbers after a break", async ({ page }) => {
	const starts = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const split = "<li>C<br>D<br>E<br>F</li><li>G</li>";
		return [
			`<ol><li>A</li><li>B</li>${split}`,
			`<ol><li value="5">A</li><li>B</li>${split}`,
			`<ol reversed><li>A</li><li>B</li>${split}`,
			"<ol><li>A</li><li>B</li><li>C</li><li>D</li><div><li>E</li></div>",
			"<ol style='columns: 2'><li>A</li><li>B</li><li>C</li><li>D</li><li>E</li><li>F</li><li>G</li><li>H</li><li>I</li>",
		].map((list) => {
			const template = document.createElement("template");
			template.innerHTML = `<div style="font: 16px/20px monospace">${list}</ol></div>`;
			template.content.querySelector("ol").style.margin = 0;
			const flow = new Fragmenter(template.content, { width: 200, height: 80 });
			return Array.from(flow, (el) => el.querySelector("ol").getAttribute("start"));
		});
	});

	// The rest of the third item comes before the fourth item on the second page.
	expect(starts).toEqual([[null, "3"], [null, "7"], ["4", "2"], [null, "5"], [null, "9"]]);
});
