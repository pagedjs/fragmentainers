import { test, expect } from "../browser-fixture.js";

test.describe("parseAnPlusB", () => {
	test("parses 'odd'", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parseAnPlusB } = await import("/src/styles/an-plus-b.js");
			return parseAnPlusB("odd");
		});
		expect(result).toEqual({ a: 2, b: 1 });
	});

	test("parses 'even'", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parseAnPlusB } = await import("/src/styles/an-plus-b.js");
			return parseAnPlusB("even");
		});
		expect(result).toEqual({ a: 2, b: 0 });
	});

	test("parses '2n+1'", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parseAnPlusB } = await import("/src/styles/an-plus-b.js");
			return parseAnPlusB("2n+1");
		});
		expect(result).toEqual({ a: 2, b: 1 });
	});

	test("parses '-n+6'", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parseAnPlusB } = await import("/src/styles/an-plus-b.js");
			return parseAnPlusB("-n+6");
		});
		expect(result).toEqual({ a: -1, b: 6 });
	});
});

test.describe("matchesAnPlusB", () => {
	test("matches odd (2n+1)", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { matchesAnPlusB } = await import("/src/styles/an-plus-b.js");
			return [1, 2, 3].map((i) => matchesAnPlusB(i, { a: 2, b: 1 }));
		});
		expect(result).toEqual([true, false, true]);
	});

	test("matches -n+3 (first 3 elements)", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { matchesAnPlusB } = await import("/src/styles/an-plus-b.js");
			return [1, 2, 3, 4].map((i) => matchesAnPlusB(i, { a: -1, b: 3 }));
		});
		expect(result).toEqual([true, true, true, false]);
	});
});


test.describe("splitSelectorList", () => {
	test("splits on top-level commas", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { splitSelectorList } = await import("/src/styles/selector-utils.js");
			return splitSelectorList("a, b, c");
		});
		expect(result).toEqual(["a", "b", "c"]);
	});

	test("ignores commas inside parens", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { splitSelectorList } = await import("/src/styles/selector-utils.js");
			return splitSelectorList(":is(a, b), c");
		});
		expect(result).toEqual([":is(a, b)", "c"]);
	});

	test("ignores commas inside attribute brackets", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { splitSelectorList } = await import("/src/styles/selector-utils.js");
			return splitSelectorList('[data-x="a,b"], p');
		});
		expect(result).toEqual(['[data-x="a,b"]', "p"]);
	});
});

test.describe("tokenizeSelector", () => {
	test("tokenizes a single compound", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { tokenizeSelector } = await import("/src/styles/selector-utils.js");
			return tokenizeSelector("li.foo");
		});
		expect(result).toEqual([{ compound: "li.foo", combinator: null }]);
	});

	test("tokenizes descendant chain", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { tokenizeSelector } = await import("/src/styles/selector-utils.js");
			return tokenizeSelector("table tr td");
		});
		expect(result).toEqual([
			{ compound: "table", combinator: " " },
			{ compound: "tr", combinator: " " },
			{ compound: "td", combinator: null },
		]);
	});

	test("tokenizes mixed combinators", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { tokenizeSelector } = await import("/src/styles/selector-utils.js");
			return tokenizeSelector("table tr:last-of-type > td.tdr");
		});
		expect(result).toEqual([
			{ compound: "table", combinator: " " },
			{ compound: "tr:last-of-type", combinator: ">" },
			{ compound: "td.tdr", combinator: null },
		]);
	});

	test("keeps parens in a compound", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { tokenizeSelector } = await import("/src/styles/selector-utils.js");
			return tokenizeSelector("li:is(a, b)");
		});
		expect(result).toEqual([{ compound: "li:is(a, b)", combinator: null }]);
	});

	test("handles sibling combinators", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { tokenizeSelector } = await import("/src/styles/selector-utils.js");
			return tokenizeSelector("h1 + p ~ span");
		});
		expect(result).toEqual([
			{ compound: "h1", combinator: "+" },
			{ compound: "p", combinator: "~" },
			{ compound: "span", combinator: null },
		]);
	});
});

test.describe("rewriteSiblingSelectors", () => {
	async function rewrite(page, selector) {
		return page.evaluate(async (selector) => {
			const m = await import("/src/styles/sibling-selectors.js");
			const text = m.rewriteSiblingSelectors(selector);
			return {
				text,
				again: m.rewriteSiblingSelectors(text),
				restored: m.restoreSiblingSelectors(text),
				token: m.parseSiblingSelectors(selector).find((b) => b.token)?.token,
			};
		}, selector);
	}

	test("rewrites a structural branch", async ({ page }) => {
		const { text, token } = await rewrite(page, "li:first-child");
		expect(token).toMatch(/^frag-[0-9a-z]+$/);
		expect(text).toBe(
			":is(li:first-child):where(:not(fragment-container *, :host *)), " +
				`:where([data-ref~="${token}"]):is(li:first-child, *)`,
		);
	});

	test("rewrites only the sibling-dependent branches of a list", async ({ page }) => {
		const { text } = await rewrite(page, "p, h2 + p, .note");
		const branches = text.split(/, (?![^(]*\))/);
		expect(branches[0]).toBe("p");
		expect(branches[1]).toBe(":is(h2 + p):where(:not(fragment-container *, :host *))");
		expect(branches[2]).toMatch(/^:where\(\[data-ref~="frag-[0-9a-z]+"\]\):is\(h2 \+ p, \*\)$/);
		expect(branches[3]).toBe(".note");
	});

	test("keeps a trailing pseudo-element outside :is()", async ({ page }) => {
		const { text, token } = await rewrite(page, "h2 + p::first-letter");
		expect(text).toBe(
			":is(h2 + p):where(:not(fragment-container *, :host *))::first-letter, " +
				`:where([data-ref~="${token}"]):is(h2 + p, *)::first-letter`,
		);
	});

	test("rewrites a structural pseudo-class nested in :not()", async ({ page }) => {
		const { text } = await rewrite(page, "p:not(:first-child)");
		expect(text.startsWith(":is(p:not(:first-child)):where(")).toBe(true);
	});

	test("leaves selectors without sibling dependence unchanged", async ({ page }) => {
		const { text } = await rewrite(page, "section > p, a:hover::after");
		expect(text).toBe("section > p, a:hover::after");
	});

	test("is idempotent and round-trips", async ({ page }) => {
		for (const selector of ["li:nth-child(2n+1)", "p, h2 + p::first-line", "a ~ b, c:last-of-type"]) {
			const { text, again, restored } = await rewrite(page, selector);
			expect(again).toBe(text);
			expect(restored).toBe(selector);
		}
	});

	test("recognises a rewritten selector after CSSOM serialization", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const m = await import("/src/styles/sibling-selectors.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("h2+p::first-letter, li:first-child:before { color: red }");
			const rule = sheet.cssRules[0];
			const original = rule.selectorText;
			rule.selectorText = m.rewriteSiblingSelectors(original);
			const serialized = rule.selectorText;
			return {
				changed: serialized !== original,
				again: m.rewriteSiblingSelectors(serialized) === serialized,
				restored: m.restoreSiblingSelectors(serialized) === original,
				branches: m.parseSiblingSelectors(serialized).map((b) => b.rewritten),
			};
		});
		expect(result).toEqual({ changed: true, again: true, restored: true, branches: [true, true] });
	});

	test("ignores similar author selectors", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const m = await import("/src/styles/sibling-selectors.js");
			return [
				':is(li):where(:not(fragment-container *, :host *)), :where([data-ref~="x"]):is(li, *)',
				':is(li:first-child):where(:not(fragment-container *, :host *)), :where([data-ref~="frag-1"]):is(li, *)',
				":is(li:first-child):where(:not(fragment-container *, :host *))",
			].map((s) => m.parseSiblingSelectors(s).some((b) => b.rewritten));
		});
		expect(result).toEqual([false, false, false]);
	});
});

test.describe("StyleResolver", () => {
	test("stamps sibling matches on the whole source and restores data-ref", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { StyleResolver } = await import("/src/measurement/passes/style-resolver.js");
			const { siblingSelectorToken } = await import("/src/styles/sibling-selectors.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("li:first-child { color: red } h2 + p { color: blue }");
			const template = document.createElement("template");
			template.innerHTML = '<ul><li data-ref="author">a</li><li>b</li></ul><h2>H</h2><p>P</p>';
			const content = template.content;
			const resolver = new StyleResolver();
			resolver.resetRules();
			for (const rule of sheet.cssRules) resolver.matchRule({ rule, wrappers: [] });
			resolver.prepareContent({ content });
			const stamped = {
				li: content.querySelector("li").getAttribute("data-ref"),
				second: content.querySelectorAll("li")[1].getAttribute("data-ref"),
				p: content.querySelector("p").getAttribute("data-ref"),
				rewritten: [...sheet.cssRules].map((r) => r.selectorText.includes("data-ref")),
			};
			resolver.restoreContent({ content });
			return {
				stamped,
				expected: {
					li: `author ${siblingSelectorToken("li:first-child")}`,
					p: siblingSelectorToken("h2 + p"),
				},
				restored: {
					li: content.querySelector("li").getAttribute("data-ref"),
					p: content.querySelector("p").hasAttribute("data-ref"),
					selectors: [...sheet.cssRules].map((r) => r.selectorText),
				},
			};
		});
		expect(result.stamped.li).toBe(result.expected.li);
		expect(result.stamped.second).toBeNull();
		expect(result.stamped.p).toBe(result.expected.p);
		expect(result.stamped.rewritten).toEqual([true, true]);
		expect(result.restored).toEqual({
			li: "author",
			p: false,
			selectors: ["li:first-child", "h2 + p"],
		});
	});

	test("never re-serializes declarations: a var() shorthand keeps its longhand", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				:root { --f: 700 20px/30px serif; }
				p { margin: 0; }
				p:first-child { font: var(--f); font-size: 31px; }
			`);
			const template = document.createElement("template");
			template.innerHTML = "<p>a</p><p>b</p>";
			const flow = new Fragmenter(template.content, { width: 300, height: 400, styles: [sheet] });
			const pages = [...flow];
			document.body.append(...pages);
			const p = pages[0].querySelector("p");
			const out = {
				rewritten: sheet.cssRules[2].selectorText.includes("data-ref"),
				fontSize: getComputedStyle(p).fontSize,
				fontWeight: getComputedStyle(p).fontWeight,
			};
			for (const el of pages) el.remove();
			flow.destroy();
			return out;
		});
		expect(result).toEqual({ rewritten: true, fontSize: "31px", fontWeight: "700" });
	});
});

test.describe("end-to-end cascade", () => {
	async function paginate(page, fixture) {
		return page.evaluate(
			async ({ css, html, height, selector, property, pseudo }) => {
				const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(
					"body { margin: 0 } li, p, h2, td { font: 16px/24px serif; margin: 0 } " +
						"ul { margin: 0; padding: 0; list-style: none } " +
						css,
				);
				const template = document.createElement("template");
				template.innerHTML = html;
				const flow = new Fragmenter(template.content, { width: 300, height, styles: [sheet] });
				const pages = [...flow];
				document.body.append(...pages);
				const out = pages.map((el) =>
					Array.from(el.querySelectorAll(selector), (node) => {
						const value = getComputedStyle(node, pseudo).getPropertyValue(property);
						return `${node.textContent}:${value}`;
					}),
				);
				for (const el of pages) el.remove();
				flow.destroy();
				return out;
			},
			fixture,
		);
	}

	test("only the first list item matches :first-child across pages", async ({ page }) => {
		const items = Array.from({ length: 7 }, (_, i) => `<li>item ${i + 1}</li>`).join("");
		const pages = await paginate(page, {
			css: "li { color: rgb(0, 128, 0) } li:first-child { color: rgb(255, 0, 0) }",
			html: `<ul>${items}</ul>`,
			height: 72,
			selector: "li",
			property: "color",
		});
		const colors = pages.flat();
		expect(pages.length).toBeGreaterThan(1);
		expect(colors).toHaveLength(7);
		expect(colors[0]).toBe("item 1:rgb(255, 0, 0)");
		for (let i = 1; i < colors.length; i++) expect(colors[i]).toBe(`item ${i + 1}:rgb(0, 128, 0)`);
	});

	test("h2 + p::first-letter applies when the p starts a page", async ({ page }) => {
		const pages = await paginate(page, {
			css: "h2 + p::first-letter { font-size: 40px }",
			html: "<p>a</p><p>b</p><h2>Head</h2><p>After head</p><p>Later</p>",
			height: 72,
			selector: "p",
			property: "font-size",
			pseudo: "::first-letter",
		});
		expect(pages[1][0]).toBe("After head:40px");
		expect(pages.flat()).toContain("Later:16px");
	});

	test("an author !important rule still beats a sibling rule on a later page", async ({ page }) => {
		const pages = await paginate(page, {
			css: "p + p { text-indent: 20px } .flush { text-indent: 0 !important }",
			html: '<p>a</p><p class="flush">b</p><p>c</p><p class="flush">d</p><p>e</p>',
			height: 48,
			selector: "p",
			property: "text-indent",
		});
		expect(pages.length).toBeGreaterThan(1);
		expect(pages.flat()).toEqual(["a:0px", "b:0px", "c:20px", "d:0px", "e:20px"]);
	});

	test("table tr:last-of-type td applies only to the last row's cells", async ({ page }) => {
		const pages = await paginate(page, {
			css: "table tr:last-of-type td { padding-bottom: 6px }",
			html: `<table><tbody>
				<tr><td>r1c1</td><td>r1c2</td></tr>
				<tr><td>r2c1</td><td>r2c2</td></tr>
				<tr><td>r3c1</td><td>r3c2</td></tr>
			</tbody></table>`,
			height: 400,
			selector: "td",
			property: "padding-bottom",
		});
		expect(pages.flat()).toEqual(["r1c1:1px", "r1c2:1px", "r2c1:1px", "r2c2:1px", "r3c1:6px", "r3c2:6px"]);
	});

	test("ul > li:nth-child(2) a applies only to the second li's anchors", async ({ page }) => {
		const pages = await paginate(page, {
			css: "ul > li:nth-child(2) a { color: rgb(255, 0, 0) }",
			html: "<ul><li><a>a1</a></li><li><a>b1</a><a>b2</a></li><li><a>c1</a></li></ul>",
			height: 400,
			selector: "a",
			property: "color",
		});
		expect(pages.flat()).toEqual([
			"a1:rgb(0, 0, 0)",
			"b1:rgb(255, 0, 0)",
			"b2:rgb(255, 0, 0)",
			"c1:rgb(0, 0, 0)",
		]);
	});

	test("an adjacent-sibling match holds when the siblings land on different pages", async ({ page }) => {
		const pages = await paginate(page, {
			css: "h2, p { height: 80px } p { color: rgb(0, 0, 0) } h2 + p { color: rgb(255, 0, 0) }",
			html: "<section><h2>Heading</h2><p>Following</p><p>Other</p></section>",
			height: 100,
			selector: "p",
			property: "color",
		});
		expect(pages.length).toBeGreaterThanOrEqual(3);
		expect(pages.flat()).toEqual(["Following:rgb(255, 0, 0)", "Other:rgb(0, 0, 0)"]);
	});

	// A forced break detaches the earlier top-level content from the
	// measurement tree, where the second h2 would be a first child.
	test("a forced break does not make the second heading match :first-child", async ({ page }) => {
		const paragraphs = Array.from({ length: 6 }, (_, i) => `<p>b${i + 1}</p>`).join("");
		const pages = await paginate(page, {
			css: "h2 { break-before: page } h2:first-child { padding-top: 48px }",
			html: `<h2>One</h2><p>a1</p><h2>Two</h2>${paragraphs}`,
			height: 120,
			selector: "h2, p",
			property: "padding-top",
		});
		expect(pages).toEqual([
			["One:48px", "a1:0px"],
			["Two:0px", "b1:0px", "b2:0px", "b3:0px", "b4:0px"],
			["b5:0px", "b6:0px"],
		]);
	});
});

test.describe("StyleResolver lifecycle", () => {
	test("restores every selector after destroy()", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				p:first-child, .a { color: red }
				@media screen { h2 + p::first-line { color: blue } }
				li:nth-child(2n) { color: green }
			`);
			const snapshot = () => [...sheet.cssRules].map((r) => r.cssText).join("\n");
			const before = snapshot();
			const template = document.createElement("template");
			template.innerHTML = "<h2>H</h2><p>a</p><ul><li>1</li><li>2</li></ul>";
			const flow = new Fragmenter(template.content, { width: 300, height: 100, styles: [sheet] });
			[...flow];
			const during = snapshot();
			flow.reflow(0, { rebuild: true });
			const afterRebuild = snapshot();
			flow.destroy();
			return { changed: during !== before, rebuilt: afterRebuild === during, restored: snapshot() === before };
		});
		expect(result).toEqual({ changed: true, rebuilt: true, restored: true });
	});

	test("two flows sharing a sheet both resolve sibling matches", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				body { margin: 0 }
				p { margin: 0; height: 40px; color: rgb(0, 0, 0) }
				h2 { margin: 0; height: 40px }
				h2 + p { color: rgb(255, 0, 0) }
			`);
			const original = sheet.cssRules[3].selectorText;
			const make = () => {
				const template = document.createElement("template");
				template.innerHTML = "<p>x</p><h2>H</h2><p>after</p><p>y</p>";
				const flow = new Fragmenter(template.content, { width: 300, height: 80, styles: [sheet] });
				const pages = [...flow];
				document.body.append(...pages);
				return { flow, pages };
			};
			const read = ({ pages }) =>
				pages.flatMap((el) => [...el.querySelectorAll("p")]).map((p) => getComputedStyle(p).color);
			const a = make();
			const b = make();
			const both = { a: read(a), b: read(b) };
			// The second flow found the rule rewritten and leaves it to the first.
			b.flow.destroy();
			const afterB = { a: read(a), selector: sheet.cssRules[3].selectorText !== original };
			a.flow.destroy();
			for (const el of [...a.pages, ...b.pages]) el.remove();
			return { both, afterB, restored: sheet.cssRules[3].selectorText === original };
		});
		const expected = ["rgb(0, 0, 0)", "rgb(255, 0, 0)", "rgb(0, 0, 0)"];
		expect(result.both).toEqual({ a: expected, b: expected });
		expect(result.afterB).toEqual({ a: expected, selector: true });
		expect(result.restored).toBe(true);
	});
});

test("flows on one stylesheet restore its selectors when the last is destroyed", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(":root li:first-child { color: red; }");
		const start = () => {
			const template = document.createElement("template");
			template.innerHTML = "<ul><li>a</li><li>b</li></ul>";
			const flow = new Fragmenter(template.content, { width: 200, height: 100, styles: [sheet] });
			flow.flow();
			return flow;
		};
		const text = () => sheet.cssRules[0].selectorText;
		const before = text();
		const first = start();
		const during = text();
		const second = start();
		first.destroy();
		const between = text();
		second.destroy();
		return { before, during, between, after: text() };
	});
	expect(result.during).not.toBe(result.before);
	expect(result.between).toBe(result.during);
	expect(result.after).toBe(result.before);
});
