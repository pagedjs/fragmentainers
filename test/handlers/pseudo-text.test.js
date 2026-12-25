import { test, expect } from "../browser-fixture.js";

/** Compose `html` in 300×100 pages and read each page's materialized pseudos. */
async function compose(page, html, css, options = {}) {
	return page.evaluate(
		async ({ html, css, stream }) => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`* { margin: 0; } h2, p { font: 10px/40px monospace; } ${css}`);
			document.adoptedStyleSheets.push(sheet);
			const template = document.createElement("template");
			template.innerHTML = html;
			const size = css.includes("@page") ? {} : { width: 300, height: 100 };
			const flow = new Fragmenter(template.content, { ...size, styles: [sheet] });
			const pages = stream ? [...flow] : [...flow.flow()];
			document.body.append(...pages);
			return pages.map((el) =>
				[...el.querySelectorAll("frag-pseudo")].map((pseudo) => ({
					text: pseudo.textContent,
					own: getComputedStyle(pseudo, `::${pseudo.dataset.pseudo}`).content,
				})),
			);
		},
		{ html, css, stream: true, ...options },
	);
}

const texts = (pages) => pages.map((page) => page.map(({ text }) => text));

test.describe("Text of materialized pseudo elements", () => {
	for (const stream of [true, false]) {
		test(`counters are written as text ${stream ? "while streaming" : "from flow()"}`, async ({
			page,
		}) => {
			const pages = await compose(
				page,
				`<section>${"<h2>x</h2>".repeat(5)}</section>`,
				`section { counter-reset: h; }
				h2 { counter-increment: h; }
				h2::before { content: "Part " counter(h, upper-roman) ": "; }`,
				{ stream },
			);
			expect(texts(pages)).toEqual([
				["Part I: ", "Part II: "],
				["Part III: ", "Part IV: "],
				["Part V: "],
			]);
			for (const { own } of pages.flat()) expect(own).toBe("none");
		});
	}

	test("a pseudo and an inline element count across fragmentainers", async ({ page }) => {
		const pages = await compose(
			page,
			`<section>${"<h2>x<i>y</i></h2>".repeat(3)}</section>`,
			`section { counter-reset: h f; }
			h2::before { counter-increment: h; content: counter(h); }
			i { counter-increment: f 10; }
			i::after { content: counter(f); }`,
		);
		expect(texts(pages)).toEqual([["1", "10", "2", "20"], ["3", "30"]]);
	});

	test("nested counters are joined", async ({ page }) => {
		const pages = await compose(
			page,
			"<div><p>a</p><div><p>b</p></div></div>",
			`div { counter-reset: s; }
			p { counter-increment: s; }
			p::before { content: counters(s, "."); }`,
		);
		expect(texts(pages)).toEqual([["1", "1.1"]]);
	});

	test("content inside a box laid out whole is counted", async ({ page }) => {
		const pages = await compose(
			page,
			'<section><div style="overflow:auto;height:30px"><b>a</b></div><p><span style="display:inline-block"><b>b</b></span></p></section>',
			`section { counter-reset: n; }
			b { counter-increment: n; }
			b::before { content: counter(n); }`,
		);
		expect(texts(pages).flat()).toEqual(["1", "2"]);
	});

	test("custom properties and custom-named counters are written as text", async ({ page }) => {
		const pages = await compose(
			page,
			"<p style='--t: \"one\"; --v: 7; counter-reset: --n var(--v)'>x</p>",
			'p::before { content: var(--t) " " counter(--n); }',
		);
		expect(texts(pages)).toEqual([["one 7"]]);
	});

	test("content the engine cannot resolve stays on the pseudo", async ({ page }) => {
		const pages = await compose(
			page,
			"<p>a</p>",
			`p { counter-reset: n 3; }
			p::before { content: counter(n, hebrew); }
			p::after { content: counter(page); }`,
		);
		expect(pages[0].map(({ text }) => text)).toEqual(["", ""]);
		expect(pages[0][0].own).toBe("counter(n, hebrew)");
		expect(pages[0][1].own).toBe("counter(page)");
	});

	for (const [label, html, css, expected] of [
		[
			"a wrapping flexbox that resets the counter",
			`<div class="f">${"<h2>x</h2>".repeat(9)}</div>`,
			".f { display: flex; flex-wrap: wrap; counter-reset: h; } h2 { width: 100px; counter-increment: h; } h2::before { content: counter(h); }",
			["1", "2", "3", "4", "5", "6", "7", "8", "9"],
		],
		[
			"a grid that increments the counter",
			`<div class="f">${"<h2>x</h2>".repeat(4)}</div><p>x</p>`,
			".f { display: grid; counter-increment: h; } h2::before, p::before { content: counter(h); }",
			["1", "1", "1", "1", "1"],
		],
		[
			"a list split over columns and pages",
			`<div class="m"><ol>${"<li>x</li>".repeat(9)}</ol></div>`,
			".m { columns: 2; column-fill: auto; } ol { counter-reset: s; list-style: none; } li { font: 10px/40px monospace; counter-increment: s; } li::before { content: counter(s); }",
			["1", "2", "3", "4", "5", "6", "7", "8", "9"],
		],
		[
			"a repeated table header",
			`<div><table><thead><tr><th><b>H</b></th></tr></thead>${"<tr><td>c</td></tr>".repeat(4)}</table><h2>x</h2></div>`,
			"@page { size: 300px 100px; margin: 0; } div { counter-reset: t; } th, td { font: 10px/30px monospace; padding: 0; } table { border-spacing: 0; } b { counter-increment: t; } b::before, h2::before { content: counter(t); }",
			["1", "1", "1"],
		],
		[
			"boxes inside display: contents elements",
			'<section><div class="c"><h2>x</h2><h2>x</h2></div><div class="c"><h2>x</h2></div><h2>x</h2></section>',
			".c { display: contents; } h2 { counter-increment: h; } h2::before { content: counter(h); }",
			["1", "2", "3", "4"],
		],
	]) {
		test(`${label} counts each element once`, async ({ page }) => {
			expect(texts(await compose(page, html, css)).flat()).toEqual(expected);
		});
	}

	test("a reset is seen inside its own element where an ancestor has the counter", async ({ page }) => {
		const pages = await compose(
			page,
			"<section><h2>a</h2><p>b</p><h2>c</h2><p>d</p></section>",
			`section { counter-reset: n; }
			h2 { counter-reset: n 5; }
			p { counter-increment: n; }
			:is(h2, p)::before { content: counters(n, "."); }`,
		);
		expect(texts(pages)).toEqual([["0.5", "1"], ["1.5", "2"]]);
	});

	test("a list goes on counting beside a box that ended earlier", async ({ page }) => {
		const list = (count) => `<ol>${"<li>x</li>".repeat(count)}</ol>`;
		const css = `* { padding: 0; } ol { list-style: none; counter-reset: n; } table { border-spacing: 0; }
			li { font: 10px/40px monospace; counter-increment: n; }
			li::before { content: counter(n); }`;
		for (const html of [
			`<table><tr><td>${list(5)}</td><td><p>x</p></td></tr></table>`,
			`<div style="display: flex">${list(5)}<p>x</p></div>`,
		]) {
			expect(texts(await compose(page, html, css))).toEqual([["1", "2"], ["3", "4"], ["5"]]);
		}
		expect(texts(await compose(page, `<div style="display: flex">${list(3)}${list(4)}</div>`, css)))
			.toEqual([["1", "2", "1", "2"], ["3", "3", "4"]]);
	});

	test("table rows count in source order, wherever their group is shown", async ({ page }) => {
		const css = `@page { size: 300px 150px; margin: 0; } table { counter-reset: n; border-spacing: 0; }
			td { font: 10px/30px monospace; padding: 0; } tr { counter-increment: n; } td::before { content: counter(n); }`;
		const foot = "<tfoot><tr><td></td></tr></tfoot>";
		const rows = `<tbody>${"<tr><td></td></tr>".repeat(6)}</tbody>`;
		expect(texts(await compose(page, `<table>${foot}${rows}</table>`, css)))
			.toEqual([["2", "3", "4", "5", "1"], ["6", "7", "1"]]);
		expect(texts(await compose(page, `<table>${rows}${foot}</table>`, css)))
			.toEqual([["1", "2", "3", "4", "7"], ["5", "6", "7"]]);
	});

	test("a custom-named counter counts across pages like any other", async ({ page }) => {
		const pages = await compose(
			page,
			`<section>${"<p>x</p>".repeat(6)}</section>`,
			"section { counter-reset: --s; } p { counter-increment: --s; } p::before { content: counter(--s); }",
		);
		expect(pages.length).toBeGreaterThan(1);
		expect(texts(pages).flat()).toEqual(["1", "2", "3", "4", "5", "6"]);
	});

	test("a counter style the author redefines stays on the pseudo", async ({ page }) => {
		const pages = await compose(
			page,
			"<p>a</p>",
			`@counter-style lower-roman { system: cyclic; symbols: X Y; }
			p { counter-increment: n; }
			p::before { content: counter(n, lower-roman); }
			p::after { content: counter(n, upper-roman); }`,
		);
		expect(texts(pages)).toEqual([["", "I"]]);
	});

	for (const [label, css] of [
		["an important declaration", 'p::before { content: counter(n) ":" !important; }'],
		["an important declaration in a layer", '@layer a { p::before { content: counter(n) ":" !important; } }'],
	]) {
		test(`written text replaces the content of ${label}`, async ({ page }) => {
			const pages = await compose(page, "<p>a</p>", `p { counter-increment: n; } ${css}`);
			expect(pages[0]).toEqual([{ text: "1:", own: "none" }]);
		});
	}

	for (const [label, css, expected] of [
		["no box of its own", "", "0px"],
		["the reset, when an author styles first letters", "section::first-letter { padding-left: 9px; }", "0px"],
	]) {
		test(`the first letter of a continuation gets ${label}`, async ({ page }) => {
			const pages = await page.evaluate(async (css) => {
				const { Fragmenter } = await import("/src/index.js");
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(`p { margin: 0; height: 60px; } ${css}`);
				document.adoptedStyleSheets.push(sheet);
				const template = document.createElement("template");
				template.innerHTML = "<section><p>a</p><p>b</p></section>";
				const flow = new Fragmenter(template.content, { width: 300, height: 100, styles: [sheet] });
				document.body.append(...flow);
				return {
					padding: getComputedStyle(document.querySelector("[data-split-from]"), "::first-letter").paddingLeft,
					resets: document.adoptedStyleSheets.some((s) =>
						[...s.cssRules].some((rule) => rule.cssText.includes("[data-split-from]::first-letter")),
					),
				};
			}, css);
			expect(pages).toEqual({ padding: expected, resets: css !== "" });
		});
	}

	test("a page yielded before layout settled shows the settled text", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");
			class Settles extends LayoutHandler {
				matchRule() {
					this.context.registerLayoutPass(1);
				}
				prepareContent({ content }) {
					this.element = content.querySelector("p");
				}
				afterLayoutPass({ pass }) {
					if (pass > 0) return null;
					this.element.style.setProperty("--t", "\"new\"");
					return { invalidate: [this.element] };
				}
			}
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("p { --t: \"old\"; margin: 0; line-height: 60px } p::before { content: var(--t); }");
			const template = document.createElement("template");
			template.innerHTML = "<p>a</p><p>b</p>";
			const saved = [...Fragmenter.handlers];
			Fragmenter.handlers.push(Settles);
			const flow = new Fragmenter(template.content, { width: 300, height: 100, styles: [sheet] });
			Fragmenter.handlers.splice(0, Infinity, ...saved);
			const first = flow.next().value;
			const pseudo = first.querySelector("frag-pseudo");
			const before = pseudo.textContent;
			flow.next();
			return { before, after: pseudo.textContent };
		});
		expect(result).toEqual({ before: "old", after: "new" });
	});
});

test.describe("formatCounter", () => {
	test("writes the predefined styles", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { formatCounter } = await import("/src/styles/counter-style.js");
			return [
				[4, "decimal"], [4, "decimal-leading-zero"], [-4, "decimal-leading-zero"],
				[1994, "lower-roman"], [4, "UPPER-ROMAN"], [4000, "upper-roman"], [0, "lower-roman"],
				[26, "lower-alpha"], [27, "lower-alpha"], [703, "upper-latin"], [0, "lower-alpha"],
				[18, "lower-greek"], [3, "disc"], [3, "none"], [3, "hebrew"],
			].map((args) => formatCounter(...args));
		});
		expect(result).toEqual([
			"4", "04", "-4", "mcmxciv", "IV", "4000", "0", "z", "aa", "AAA", "0", "σ", "•", "", null,
		]);
	});

	test("generated text reads strings, escapes and symbols", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { generatedText } = await import("/src/styles/counter-style.js");
			const stackOf = (name) => ({ a: [1, 2], empty: [] })[name] ?? null;
			return [
				"\"x\\a y\\\"\" counter(a)", "counters(a, \" - \", lower-roman)", "counter(a, \"*\")",
				"counter(empty)", "counter(unknown)", "url(\"a.png\")", "\"a\" / \"b\"", "open-quote", "none",
			].map((content) => generatedText(content, stackOf));
		});
		expect(result).toEqual(["x\ny\"2", "i - ii", "*", "0", null, null, null, null, null]);
	});
});
