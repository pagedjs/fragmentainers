import { test, expect } from "../browser-fixture.js";

/**
 * Lay out top-level content in fragmentainers of five 20px lines.
 *
 * @param {import("@playwright/test").Page} page
 * @param {string} html
 * @returns {Promise<string[]>} The text of each fragmentainer
 */
async function layOut(page, html) {
	return page.evaluate(async (html) => {
		const { Fragmenter } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			body, p, div { font: 16px/20px monospace; orphans: 1; widows: 1; margin: 0; }
			.break { break-before: page; }
		`);
		const template = document.createElement("template");
		template.innerHTML = html;
		const flow = new Fragmenter(template.content, { width: 200, height: 100, styles: [sheet] });
		try {
			return [...flow].map((element) => element.textContent.trim().replace(/\s+/g, " "));
		} finally {
			flow.destroy();
		}
	}, html);
}

test.describe("top-level text in a source with forced breaks", () => {
	test("stays in order with the inline elements and blocks around it", async ({ page }) => {
		const pages = await layOut(
			page,
			'Some <b>bold</b> <i>italic</i> text<p class="break">Next</p> after it<p class="break">Last</p>',
		);
		expect(pages).toEqual(["Some bold italic text", "Next after it", "Last"]);
	});

	test("continues beside a box that overflows from an earlier segment", async ({ page }) => {
		const lines = (name, count) => Array.from({ length: count }, (_, i) => `${name}${i}`).join("<br>");
		const pages = await layOut(
			page,
			`<div style="height: 20px">${lines("a", 12)}</div>
			<p class="break">Next</p>${lines("b", 9)}
			<p class="break">Last</p>`,
		);
		expect(pages.join(" ").match(/b\d/g)).toEqual(Array.from({ length: 9 }, (_, i) => `b${i}`));
		expect(pages.at(-1)).toBe("Last");
	});

	test("resumes beside a named box that does not break", async ({ page }) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter, RegionResolver } = await import("/src/index.js");
			const regions = [200, 300, 200, 300].map((width) => {
				const region = document.createElement("div");
				region.style.cssText = `width: ${width}px; height: 60px`;
				document.body.append(region);
				return region;
			});
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("body, p { font: 16px/20px monospace; margin: 0; orphans: 1; widows: 1; } .named { page: named; }");
			const template = document.createElement("template");
			const lines = (...names) => names.map((name) => name.padEnd(16, "-")).join(" ");
			template.innerHTML = `<p>a</p><b>bold</b> ${lines("one", "two", "three", "four")}
				<p class="named">b</p>${lines("five", "six", "seven", "eight")}<p>c</p>`;
			const flow = new Fragmenter(template.content, { resolver: new RegionResolver(regions), styles: [sheet] });
			const pages = [...flow].map((element) => element.textContent.replace(/[-\s]+/g, " ").trim());
			flow.destroy();
			for (const region of regions) region.remove();
			return pages;
		});
		expect(pages).toEqual(["abold one two", "three four b", "five six seven", "eight c"]);
	});

	test("keeps the author's widows when a finished flow is laid out again", async ({ page }) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("body, p { font: 16px/20px monospace; margin: 0; widows: 1; } .break { break-before: page; }");
			const template = document.createElement("template");
			template.innerHTML = '1<br>2<br>3<br>4<br>5<br>6<p class="break">Last</p>';
			const flow = new Fragmenter(template.content, { width: 200, height: 100, styles: [sheet] });
			flow.flow();
			const pages = [...flow.reflow(0)].map((element) => element.textContent);
			flow.destroy();
			return pages;
		});
		expect(pages).toEqual(["12345", "6", "Last"]);
	});
});
