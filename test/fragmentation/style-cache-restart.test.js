import { test, expect } from "../browser-fixture.js";

// 200 paragraphs at 28px a line pitch fill 10 pages of 600px.
async function paragraphs({ count = 200, css = "p { margin: 0 0 8px; font: 14px/20px serif }" } = {}) {
	const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
	const sheet = new CSSStyleSheet();
	sheet.replaceSync(css);
	const frag = document.createDocumentFragment();
	for (let i = 0; i < count; i++) {
		const p = document.createElement("p");
		p.textContent = "Lorem ipsum dolor sit amet";
		frag.appendChild(p);
	}
	return { Fragmenter, sheet, frag };
}

const restarts = {
	"reflow()": "flow.reflow()",
};

test.describe("style cache across layout restarts", () => {
	for (const [name, restart] of Object.entries(restarts)) {
		test(`a mid-flow ${name} keeps consulting the cache and sees a style edit`, async ({ page }) => {
			const result = await page.evaluate(async ({ make, restart }) => {
				const { StyleCache } = await import("/src/styles/style-cache.js");
				const { Fragmenter, sheet, frag } = await (0, eval)(`(${make})`)();
				const values = StyleCache.prototype.values;
				let calls = 0;
				StyleCache.prototype.values = function (...args) {
					calls++;
					return values.apply(this, args);
				};
				try {
					const flow = new Fragmenter(frag, { width: 400, height: 600, styles: [sheet] });
					flow.next();
					flow.next();
					sheet.insertRule("p { margin-top: 4px }", sheet.cssRules.length);
					calls = 0;
					new Function("flow", restart)(flow);
					const margins = flow.fragments.at(-1).childFragments.map((f) => f.node.marginBlockStart);
					const pages = flow.fragments.length;
					flow.destroy();
					return { calls, margins, pages };
				} finally {
					StyleCache.prototype.values = values;
				}
			}, { make: paragraphs.toString(), restart });
			expect(result.pages).toBe(10);
			expect(result.calls).toBeGreaterThan(0);
			expect(result.margins.length).toBeGreaterThan(0);
			expect(result.margins.every((margin) => margin === 4)).toBe(true);
		});
	}
});
