import { test, expect } from "../browser-fixture.js";

test.describe("computedStyleMap", () => {
	// Chromium supports every property the engine reads, and uses the native map.
	test.beforeEach(({ page }) => page.evaluate(() => {
		const supports = window.CSS.supports.bind(window.CSS);
		window.CSS.supports = (name, ...rest) => name !== "orphans" && supports(name, ...rest);
	}));

	test("returns null for a property the browser does not support", async ({ page }) => {
		const value = await page.evaluate(async () => {
			const { computedStyleMap } = await import("/src/styles/computed-style-map.js");
			return computedStyleMap(document.body).get("not-a-property");
		});
		expect(value).toBeNull();
	});

	test("reads a property supported only under its -webkit- alias", async ({ page }) => {
		const value = await page.evaluate(async () => {
			const { computedStyleMap } = await import("/src/styles/computed-style-map.js");
			document.body.style.webkitTextStrokeWidth = "3px";
			return computedStyleMap(document.body).get("text-stroke-width")?.toString();
		});
		expect(value).toBe("3px");
	});
});
