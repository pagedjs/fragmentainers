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
		const { Fragmenter, LayoutHandler } = await import("/src/index.js");
		const { REMOVED } = await import("/src/handlers.js");
		class RemoveAsides extends LayoutHandler {
			layoutNode({ node }) {
				return node.element?.localName === "aside" ? REMOVED : null;
			}
		}
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("p { height: 50px; margin: 0; } .break { break-before: page; }");
		const template = document.createElement("template");
		template.innerHTML = html;

		let flow;
		try {
			flow = new Fragmenter(template.content, { width: 200, height: 120, styles: [sheet], handlers: [RemoveAsides] });
			return [...flow].map((element) =>
				[...element.querySelectorAll("p")].map((p) => p.textContent).join(" "),
			);
		} finally {
			flow?.destroy();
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

	test("share a page with the next segment when a handler removes all they hold", async ({ page }) => {
		const pages = await layOut(page, `
			<aside>Note</aside>
			<p class="break">A</p>
			<p>B</p>
			<p class="break">C</p>
		`);
		expect(pages).toEqual(["A B", "C"]);
	});
});
