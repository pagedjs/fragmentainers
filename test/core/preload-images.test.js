import { test, expect } from "../browser-fixture.js";

test("preloadImages keeps images and the author's sizing", async ({ page }) => {
	await page.route("**/preload-fixture/*.svg", (route) =>
		route.fulfill({
			contentType: "image/svg+xml",
			body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"/>',
		}),
	);

	const sizes = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const content = document.createElement("div");
		content.innerHTML = `
			<img src="/preload-fixture/percentage.svg" style="width: 50%">
			<img src="/preload-fixture/attribute.svg" width="100">
			<img src="/preload-fixture/maximum.svg" style="max-width: 100%">
			<img srcset="/preload-fixture/candidate.svg 4x">`;
		const flow = new Fragmenter(content, { width: 300, height: 600, styles: [] });
		await flow.preloadImages();
		document.body.append(...flow);
		const sizes = Array.from(document.querySelectorAll("fragment-container img"), (img) => {
			const { width, height } = img.getBoundingClientRect();
			return [width, height];
		});
		flow.destroy();
		return sizes;
	});

	expect(sizes).toEqual([[150, 75], [100, 50], [300, 150], [100, 50]]);
});
