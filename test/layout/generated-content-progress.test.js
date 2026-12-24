import { test, expect } from "../browser-fixture.js";

const SUFFIX = "' and a very long suffix to wrap over several lines of the box '";

const GENERATED = "1 and a very long suffix to wrap over several lines of the box";

/**
 * Paginate into 260px by 70px pages, giving up once the page count shows that
 * layout is not progressing.
 */
function paginate(page, css, html) {
	return page.evaluate(async ({ css, html }) => {
		const { Fragmenter } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`a, p, td, th { margin: 0; padding: 0; font: 20px/30px monospace; } a { display: block; counter-increment: x; } ${css}`);
		const template = document.createElement("template");
		template.innerHTML = html;
		const flow = new Fragmenter(template.content, { width: 260, height: 70, styles: [sheet] });
		const pages = [];
		for (const fragment of flow) {
			document.body.append(fragment);
			pages.push(fragment);
			if (pages.length > 10) break;
		}
		const text = pages.map((fragment) => fragment.textContent.trim());
		const pseudos = pages.map((fragment) => fragment.querySelectorAll("frag-pseudo").length);
		for (const fragment of pages) fragment.remove();
		flow.destroy();
		return { text, pseudos };
	}, { css, html });
}

test("a wrapping ::after with a counter overflows one page and layout continues", async ({ page }) => {
	const result = await paginate(
		page,
		`a::after { content: counter(x) ${SUFFIX}; }`,
		"<a>Link</a><p>Tail</p>",
	);
	expect(result).toEqual({ text: ["Link", GENERATED, "Tail"], pseudos: [0, 1, 0] });
});

test("a wrapping ::after with a counter is placed in a table with a header", async ({ page }) => {
	const result = await paginate(
		page,
		`table { border-spacing: 0; } a::after { content: counter(x) ${SUFFIX}; }`,
		"<table><thead><tr><th>Head</th></tr></thead><tbody><tr><td><a>Link</a></td></tr></tbody></table><p>Tail</p>",
	);
	expect(result.pseudos.reduce((total, count) => total + count, 0)).toBe(1);
	expect(result.text.join(" ").replace(/\s+/g, " ").trim()).toBe(`Head Link ${GENERATED} Tail`);
});
