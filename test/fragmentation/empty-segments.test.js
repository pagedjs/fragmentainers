import { test, expect } from "../browser-fixture.js";

/**
 * Lay out top-level content in 200x120 fragmentainers.
 *
 * @param {import("@playwright/test").Page} page
 * @param {string} html
 * @returns {Promise<string[]>} The paragraph text of each fragmentainer
 */
async function layOut(page, html) {
	return page.evaluate(async (html) => {
		const { Fragmenter } = await import("/src/index.js");
		const { PageFloat } = await import("/src/handlers.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("p { height: 50px; margin: 0; } .break { break-before: page; }");
		const template = document.createElement("template");
		template.innerHTML = html;

		const handlers = Fragmenter.handlers;
		Fragmenter.handlers = [...handlers, PageFloat];
		let flow;
		try {
			flow = new Fragmenter(template.content, { width: 200, height: 120, styles: [sheet] });
			return [...flow].map((element) =>
				[...element.querySelectorAll("p")].map((p) => p.textContent).join(" "),
			);
		} finally {
			flow?.destroy();
			Fragmenter.handlers = handlers;
		}
	}, html);
}

test.describe("segments without in-flow content", () => {
	test("take a page each when they hold empty boxes", async ({ page }) => {
		const pages = await layOut(page, `
			<div></div>
			<p class="break">A</p>
			${"<div class=\"break\"></div>".repeat(5)}
			<p class="break">B</p>
			<p>C</p>
		`);
		expect(pages).toEqual(["", "A", "", "", "", "", "", "B C"]);
	});

	test("share a page with the next segment when they hold only page floats", async ({ page }) => {
		const pages = await layOut(page, `
			<div style="--float-reference:page;--float:top">Float</div>
			<p class="break">A</p>
			<p>B</p>
			<p class="break">C</p>
		`);
		expect(pages).toEqual(["A B", "C"]);
	});
});
