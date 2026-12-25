import { test, expect } from "../browser-fixture.js";

/**
 * Lay out a paragraph in fragmentainers of three 32px lines.
 *
 * @param {import("@playwright/test").Page} page
 * @param {string} html
 * @returns {Promise<string[]>} The text of each fragmentainer
 */
async function layOut(page, html) {
	return page.evaluate(async (html) => {
		const { Fragmenter } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("p { font: 16px/32px monospace; orphans: 1; widows: 1; margin: 0; }");
		const template = document.createElement("template");
		template.innerHTML = `<p>${html}</p>`;
		const flow = new Fragmenter(template.content, { width: 200, height: 96, styles: [sheet] });
		try {
			return [...flow].map((element) => element.textContent.trim());
		} finally {
			flow.destroy();
		}
	}, html);
}

test.describe("ruby", () => {
	test("annotations take no lines of their own", async ({ page }) => {
		const lines = Array.from({ length: 5 }, (_, i) => `a${i} <ruby>b${i}<rt>c${i}</rt></ruby> d${i}`);
		expect(await layOut(page, lines.join("<br>"))).toEqual([
			"a0 b0c0 d0a1 b1c1 d1a2 b2c2 d2",
			"a3 b3c3 d3a4 b4c4 d4",
		]);
	});

	test("a ruby element continues on the next page with the annotations of its bases", async ({ page }) => {
		const pairs = Array.from({ length: 5 }, (_, i) => `baseaswide${i} <rt>c${i}</rt>`);
		expect(await layOut(page, `<ruby>${pairs.join("")}</ruby>`)).toEqual([
			"baseaswide0 c0baseaswide1 c1baseaswide2 c2",
			"baseaswide3 c3baseaswide4 c4",
		]);
	});
});
