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

test("html and body rules leave the block size of a page alone", async ({ page }) => {
	const sizes = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const vertical = "html { writing-mode: vertical-rl }";
		return [
			"html { height: auto }",
			"body { height: 20px }",
			"body { width: 200px }",
			`${vertical} body { width: auto }`,
			`${vertical} body { height: 200px }`,
			"body { height: 20px !important }",
			"html { min-height: 500px !important }",
			"body { max-height: 50px !important }",
			"body { height: 20px !important; width: 200px !important }",
			`${vertical} body { width: auto !important }`,
			"@layer base { body { height: 20px !important } }",
		].map((css) => {
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`@page { size: 300px; margin: 0 } body { margin: 0 } ${css}`);
			const content = document.createRange().createContextualFragment("<p>text</p>");
			const flow = new Fragmenter(content, { styles: [sheet] });
			const area = document.createElement("div");
			area.style.cssText = "width: 300px; height: 300px";
			document.body.append(area);
			area.append(...flow);
			const { offsetWidth, offsetHeight } = area.firstElementChild;
			area.remove();
			flow.destroy();
			return [offsetWidth, offsetHeight];
		});
	});
	expect(sizes).toEqual([
		[300, 300],
		[300, 300],
		[200, 300],
		[300, 300],
		[300, 200],
		[300, 300],
		[300, 300],
		[300, 300],
		[200, 300],
		[300, 300],
		[300, 300],
	]);
});

test("a body shorthand with var() reaches the page", async ({ page }) => {
	const style = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`@page { size: 300px }
			:root { --color: rgb(0, 0, 255); --space: 7px }
			body { background: var(--color); padding: var(--space) }`);
		const content = document.createRange().createContextualFragment("<p>text</p>");
		const flow = new Fragmenter(content, { styles: [sheet] });
		document.body.append(...flow);
		const { backgroundColor, paddingLeft } = getComputedStyle(document.querySelector("fragment-container"));
		flow.destroy();
		return { backgroundColor, paddingLeft };
	});
	expect(style).toEqual({ backgroundColor: "rgb(0, 0, 255)", paddingLeft: "7px" });
});
