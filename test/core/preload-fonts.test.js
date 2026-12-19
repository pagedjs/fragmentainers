import { test, expect } from "../browser-fixture.js";

test.describe("Fragmenter.preloadFonts", () => {
	test("requests @font-face sources relative to their linked stylesheet", async ({ page }) => {
		const requested = [];
		await page.route("**/*.woff2", (route) => {
			requested.push(new URL(route.request().url()).pathname);
			return route.fulfill({ status: 404, body: "" });
		});
		await page.route("**/preload-fixture/fonts/faces.css", (route) =>
			route.fulfill({
				contentType: "text/css",
				body: `@font-face { font-family: PreloadFace; src: url("face.woff2") format("woff2"); }
					p { font-family: PreloadFace, serif; }`,
			}),
		);

		const fontDisplay = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const link = document.createElement("link");
			link.rel = "stylesheet";
			link.href = "/preload-fixture/fonts/faces.css";
			const loaded = new Promise((resolve) => link.addEventListener("load", resolve, { once: true }));
			document.head.append(link);
			await loaded;

			const content = document.createElement("div");
			content.innerHTML = "<p>Text</p>";
			const flow = new Fragmenter(content, { width: 400, height: 400 });
			await flow.preloadFonts();
			flow.destroy();
			return link.sheet.cssRules[0].style.getPropertyValue("font-display");
		});

		expect(requested).toEqual(["/preload-fixture/fonts/face.woff2"]);
		expect(fontDisplay).toBe("");
	});
});
