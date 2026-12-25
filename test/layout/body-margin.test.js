import { test, expect } from "../browser-fixture.js";

/**
 * Lay out `<p>` content on 300px pages with `bodyCss` on the body, render the
 * first page, and lay out the same markup natively inside a body stand-in.
 *
 * @param {import("@playwright/test").Page} page
 * @param {{ bodyCss?: string, pCss: string, paragraphs?: number }} options
 * @returns {Promise<{ engine: number, native: number, pages: number }>} The
 *   first paragraph's offset from the top of the page area in the engine's
 *   output and in native layout, and the engine's page count.
 */
async function firstParagraph(page, { bodyCss = "", pCss, paragraphs = 1 }) {
	return page.evaluate(async ({ bodyCss, pCss, paragraphs }) => {
		const { Fragmenter } = await import("/src/index.js");
		const markup = "<p>a</p>".repeat(paragraphs);
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			@page { size: 300px 300px; margin: 0; }
			body { ${bodyCss} }
			p { ${pCss} }
		`);
		const content = document.createRange().createContextualFragment(markup);
		const flow = new Fragmenter(content, { styles: [sheet] });

		// Both wrappers are formatting contexts, so no margin escapes either.
		const engineArea = document.createElement("div");
		engineArea.style.cssText = "display: flow-root; width: 300px; height: 300px";
		const nativeArea = document.createElement("div");
		nativeArea.style.cssText = "display: flow-root; width: 300px";
		nativeArea.innerHTML = `<div style="margin: 8px; ${bodyCss}">${markup.replaceAll(
			"<p>",
			`<p style="${pCss}">`,
		)}</div>`;
		document.body.append(engineArea, nativeArea);

		const containers = [...flow];
		engineArea.append(containers[0]);
		const offset = (area) =>
			area.querySelector("p").getBoundingClientRect().y - area.getBoundingClientRect().y;
		const result = { engine: offset(engineArea), native: offset(nativeArea), pages: containers.length };
		engineArea.remove();
		nativeArea.remove();
		flow.destroy();
		return result;
	}, { bodyCss, pCss, paragraphs });
}

test.describe("first-page body margin", () => {
	test("collapses with a larger first-child margin", async ({ page }) => {
		const { engine, native } = await firstParagraph(page, { pCss: "margin: 16px 0" });
		expect(native).toBe(16);
		expect(engine).toBe(native);
	});

	test("adds its own space above a first child without a margin", async ({ page }) => {
		const { engine, native } = await firstParagraph(page, { pCss: "margin: 0" });
		expect(native).toBe(8);
		expect(engine).toBe(native);
	});

	test("follows an author body margin", async ({ page }) => {
		const { engine, native } = await firstParagraph(page, {
			bodyCss: "margin: 24px",
			pCss: "margin: 16px 0",
		});
		expect(native).toBe(24);
		expect(engine).toBe(native);
	});

	test("stays separate from the first child's margin behind body padding", async ({ page }) => {
		const { engine, native } = await firstParagraph(page, {
			bodyCss: "padding-top: 10px",
			pCss: "margin: 16px 0",
		});
		expect(native).toBe(8 + 10 + 16);
		expect(engine).toBe(native);
	});

	test("stays separate from the first child's margin behind a body border", async ({ page }) => {
		const { engine, native } = await firstParagraph(page, {
			bodyCss: "border-top: 2px solid",
			pCss: "margin: 16px 0",
		});
		expect(native).toBe(8 + 2 + 16);
		expect(engine).toBe(native);
	});

	test("behind body padding, takes page space before the content", async ({ page }) => {
		// 300px page: 8px margin, 10px padding and two 16px paragraph margins
		// leave 250px, so two 125px paragraphs fit and two 126px ones do not.
		const bodyCss = "padding: 10px 0 0; margin-bottom: 0";
		const fits = await firstParagraph(page, {
			bodyCss,
			pCss: "margin: 16px 0 0; height: 125px",
			paragraphs: 2,
		});
		expect(fits.pages).toBe(1);

		const overflows = await firstParagraph(page, {
			bodyCss,
			pCss: "margin: 16px 0 0; height: 126px",
			paragraphs: 2,
		});
		expect(overflows.pages).toBe(2);
	});
});

test("body padding and border are drawn at the body's own ends, or on every page under clone", async ({
	page,
}) => {
	const layOut = (bodyCss) =>
		page.evaluate(async (bodyCss) => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				@page { size: 300px 200px; margin: 0; }
				body { margin: 0; padding: 30px 0 10px; border: solid; border-width: 10px 0; ${bodyCss} }
				p { margin: 0; height: 20px; }
			`);
			const content = document.createRange().createContextualFragment("<p>a</p>".repeat(16));
			const flow = new Fragmenter(content, { styles: [sheet] });
			const pageArea = document.createElement("div");
			pageArea.style.cssText = "width: 300px; height: 200px";
			document.body.append(pageArea);
			const pages = [...flow].map((container) => {
				pageArea.replaceChildren(container);
				const { top, height } = container.getBoundingClientRect();
				const lines = [...container.querySelectorAll("p")];
				return {
					start: lines[0].getBoundingClientRect().top - top,
					end: lines.at(-1).getBoundingClientRect().bottom - top,
					height,
				};
			});
			pageArea.remove();
			flow.destroy();
			return pages;
		}, bodyCss);

	// `height` is the 200px page area plus the padding and border drawn.
	expect(await layOut("")).toEqual([
		{ start: 40, end: 200, height: 240 },
		{ start: 0, end: 160, height: 220 },
	]);
	expect(await layOut("box-decoration-break: clone")).toEqual([
		{ start: 40, end: 180, height: 260 },
		{ start: 40, end: 180, height: 260 },
		{ start: 40, end: 80, height: 260 },
	]);
});

test("the body starts after a blank first page", async ({ page }) => {
	const pages = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			@page { size: 300px 200px; margin: 0; }
			body { margin: 15px; padding: 20px; border: 10px solid; }
			p { margin: 0; break-before: left; }
		`);
		const content = document.createRange().createContextualFragment("<p>a</p>");
		const flow = new Fragmenter(content, { styles: [sheet] });
		const containers = [...flow];
		document.body.append(...containers);
		const styles = containers.map((container) => {
			const { marginTop, padding, borderWidth } = getComputedStyle(container);
			return { marginTop, padding, borderWidth };
		});
		flow.destroy();
		return styles;
	});

	expect(pages).toEqual([
		{ marginTop: "0px", padding: "0px", borderWidth: "0px" },
		{ marginTop: "15px", padding: "20px", borderWidth: "10px" },
	]);
});
