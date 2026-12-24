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

test("preloadImages sizes objects by their image, or by their fallback content", async ({ page }) => {
	await page.route("**/preload-fixture/*", (route) => {
		const svg = {
			"fixed.svg": 'width="200.4" height="200"',
			"viewbox.svg": 'viewBox="0 0 400 200"',
		}[route.request().url().split("/").pop()];
		if (!svg) return route.fulfill({ status: 404 });
		return route.fulfill({
			contentType: "image/svg+xml",
			body: `<svg xmlns="http://www.w3.org/2000/svg" ${svg}/>`,
		});
	});

	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const styles = new CSSStyleSheet();
		styles.replaceSync("object, p { display: block; margin: 0 } p { height: 20px }");
		const object = (name, style = "") =>
			`<object data="/preload-fixture/${name}.svg" type="image/svg+xml" style="${style}"><p>fallback</p></object>`;
		const dataUrl = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'/>";
		const content = document.createElement("div");
		content.innerHTML =
			object("fixed") + object("fixed", "height: 50px") + object("viewbox") +
			`<object data="${dataUrl}"></object>` + object("missing") + "<p>after</p>";
		const flow = new Fragmenter(content, { width: 300, height: 1000, styles: [styles] });
		await flow.preloadImages();
		const pages = [...flow];
		document.body.append(...pages);
		const objects = [...document.querySelectorAll("fragment-container object")];
		await Promise.all(
			objects.slice(0, 4).map((el) => new Promise((resolve) => el.addEventListener("load", resolve))),
		);
		const sizes = objects.map((el) => [el.offsetWidth, el.offsetHeight]);
		const blockSize = flow.fragments[0].childFragments[0].blockSize;
		flow.destroy();
		return { sizes, blockSize };
	});

	expect(result.sizes).toEqual([[200, 200], [50, 50], [300, 150], [300, 300], [300, 20]]);
	expect(result.blockSize).toBe(740);
});
