import { test, expect } from "../browser-fixture.js";

/**
 * Read a paragraph's text size where it is laid out and on the finished page.
 *
 * @param {import("@playwright/test").Page} page
 * @param {string} css - Author rules
 * @returns {Promise<{ laid: string[], painted: string[] }>} Font size and
 *   line height
 */
async function textSizes(page, css) {
	return page.evaluate(async (css) => {
		const { Fragmenter } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`@page { size: 300px } ${css}`);
		const read = (p) => {
			const { fontSize, lineHeight } = getComputedStyle(p);
			return [fontSize, lineHeight];
		};
		document.body.className = "article";
		const content = document.createRange().createContextualFragment("<p>text</p>");
		const source = content.firstElementChild;
		const flow = new Fragmenter(content, { styles: [sheet] });
		flow.layout();
		const laid = read(source);
		document.body.append(...flow);
		const painted = read(document.querySelector("fragment-container p"));
		flow.destroy();
		return { laid, painted };
	}, css);
}

test("rules through body and :root size the content that is laid out", async ({ page }) => {
	const { laid, painted } = await textSizes(
		page,
		"body.article p { font-size: 24px } :root p { line-height: 40px }",
	);
	expect(laid).toEqual(["24px", "40px"]);
	expect(painted).toEqual(laid);
});

test("a relative font size on body applies once", async ({ page }) => {
	const { laid, painted } = await textSizes(
		page,
		"html { font-size: 62.5% } body { font-size: 2em; line-height: 40px }",
	);
	expect(laid).toEqual(["20px", "40px"]);
	expect(painted).toEqual(laid);
});
