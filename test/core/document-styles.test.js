import { test, expect } from "../browser-fixture.js";

test.describe("Fragmenter without styles", () => {
	test("lays out with the document's sheets", async ({ page }) => {
		const count = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const style = document.createElement("style");
			style.textContent = "p { margin: 0; height: 100px; }";
			document.head.append(style);

			const content = document.createElement("div");
			content.innerHTML = "<p>A</p><p>B</p><p>C</p>";
			return [...new Fragmenter(content, { width: 200, height: 100 })].length;
		});

		expect(count).toBe(3);
	});

	test("includes imported sheets in their layer", async ({ page }) => {
		await page.route("**/imported.css", (route) =>
			route.fulfill({ contentType: "text/css", body: "div p { margin: 100px; height: 100px; }" }),
		);
		const count = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const style = document.createElement("style");
			style.textContent = '@import "/imported.css" layer(base); p { margin: 0; }';
			const loaded = new Promise((resolve) => style.addEventListener("load", resolve, { once: true }));
			document.head.append(style);
			await loaded;

			const content = document.createElement("div");
			content.innerHTML = "<p>A</p><p>B</p><p>C</p>";
			return [...new Fragmenter(content, { width: 200, height: 100 })].length;
		});

		expect(count).toBe(3);
	});
});
