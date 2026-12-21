import { test, expect } from "../browser-fixture.js";

test.describe("matchFragmentIds", () => {
	test("matches an id with or without a fragment number", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { matchFragmentIds } = await import("/src/styles/fragment-ids.js");
			const matches = (selector, id) => {
				const el = document.createElement("i");
				el.id = id;
				return el.matches(matchFragmentIds(selector));
			};
			return ["intro", "1a", "é:x", "1 b"].map((id) => {
				const selector = `i#${window.CSS.escape(id)}`;
				return [matches(selector, id), matches(selector, `${id}~2`), matches(selector, `${id}s`)];
			});
		});
		for (const entry of result) expect(entry).toEqual([true, true, false]);
	});

	test("leaves a # in a string or an escape alone", async ({ page }) => {
		const selectors = ['a[href="#x"]', ".a\\#b"];
		const result = await page.evaluate(async (list) => {
			const { matchFragmentIds } = await import("/src/styles/fragment-ids.js");
			return list.map(matchFragmentIds);
		}, selectors);
		expect(result).toEqual(selectors);
	});

	test("keeps a rewritten selector and the specificity", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { matchFragmentIds } = await import("/src/styles/fragment-ids.js");
			const { selectorSpecificity } = await import("/src/styles/selector-utils.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`${matchFragmentIds("#a > p:not(#b)")} {}`);
			const { selectorText } = sheet.cssRules[0];
			return {
				again: matchFragmentIds(selectorText) === selectorText,
				specificity: selectorSpecificity(selectorText),
			};
		});
		expect(result).toEqual({ again: true, specificity: [2, 0, 1] });
	});
});

test.describe("Styles on continuations", () => {
	/** Compose `html` with `css` in 200×100 pages, and read the color each page's `target` has. */
	const colors = (page, html, css, target = "p") =>
		page.evaluate(
			async ({ html, css, target }) => {
				const { Fragmenter } = await import("/src/index.js");
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(`* { margin: 0; } p { line-height: 20px; } ${css}`);
				document.adoptedStyleSheets.push(sheet);
				const template = document.createElement("template");
				template.innerHTML = html;
				const flow = new Fragmenter(template.content, { width: 200, height: 100, styles: [sheet] });
				const pages = [...flow];
				document.body.append(...pages);
				return pages.map((el) => getComputedStyle(el.querySelector(target)).color);
			},
			{ html, css, target },
		);
	const RED = "rgb(255, 0, 0)";
	const LINES = "x<br>".repeat(8);

	for (const [label, css] of [
		["an id", "#ch { color: red; }"],
		["an id in a nested rule", "div { #ch & , & #ch { color: red; } }"],
		["the start of an id", '[id^="c"] { color: red; }'],
		["a missing role", "p:not([role]) { color: red; }"],
	]) {
		test(`a continuation keeps the styles of ${label}`, async ({ page }) => {
			expect(await colors(page, `<div><p id="ch">${LINES}</p></div>`, css)).toEqual([RED, RED]);
		});
	}

	test("a continuation keeps the styles of a pseudo-element under an id", async ({ page }) => {
		const html = `<div id="book">${"<p>x</p>".repeat(8)}</div>`;
		const css = '#book p::before { content: "a"; color: red; }';
		expect(await colors(page, html, css, "frag-pseudo")).toEqual([RED, RED]);
	});

	test("flows on one stylesheet restore it when the last is destroyed", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("#a, #b, li:first-child { color: red; }");
			const start = (html) => {
				const template = document.createElement("template");
				template.innerHTML = html;
				const flow = new Fragmenter(template.content, { width: 200, height: 100, styles: [sheet] });
				[...flow];
				return flow;
			};
			const text = () => sheet.cssRules[0].selectorText;
			const before = text();
			const first = start('<p id="a">x</p>');
			const during = text();
			const second = start('<p id="b">y</p>');
			first.destroy();
			const between = text();
			second.destroy();
			return { before, during, between, after: text() };
		});
		expect(result.during).toContain('[id^="b~"]');
		expect(result.between).toBe(result.during);
		expect(result.after).toBe(result.before);
	});
});
