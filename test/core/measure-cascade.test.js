import { test, expect } from "../browser-fixture.js";
import { readTopLevel as read } from "../fixtures/top-level-read.js";

const UNBROKEN = { first: null, pages: ["OneKTwo"] };
const BREAK_BEFORE = { first: "One", pages: ["One", "KTwo"] };
const NAMED = { first: "One", pages: ["One", "K", "Two"], names: [null, "chapter", null] };

test.describe("measurer cascade: importance of all", () => {
	test("all !important beats a normal declaration later in its block", async ({ page }) => {
		const result = await read(page, ".k { all: unset !important; break-before: page; }");
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("all !important beats a normal declaration earlier in its block", async ({ page }) => {
		const result = await read(page, ".k { break-before: page; all: unset !important; }");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("all !important beats a named page later in its block", async ({ page }) => {
		const result = await read(page, ".k { all: initial !important; page: chapter; }");
		expect(result.computed.page).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("all !important beats a more specific normal declaration", async ({ page }) => {
		const result = await read(
			page,
			"div.k.k { break-before: page; } .k { all: unset !important; }",
		);
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("all !important in the style attribute beats the declaration after it", async ({ page }) => {
		const result = await read(
			page,
			"",
			'<p>One</p><div class="k" style="all: unset !important; break-before: page">K</div><p>Two</p>',
		);
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("an !important declaration after all !important keeps its value", async ({ page }) => {
		const result = await read(
			page,
			".k { all: unset !important; break-before: page !important; }",
		);
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("an !important forced break beats a less specific all !important", async ({ page }) => {
		const result = await read(
			page,
			"div.k { break-before: page !important; } .k { all: unset !important; }",
		);
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("a normal all after an !important declaration leaves the break to computed style", async ({ page }) => {
		// CSSOM reports the block's `all` value for break-before here, so the
		// measurer cannot read the declaration that wins.
		const result = await read(
			page,
			"div.k { display: block; } .k { break-before: page !important; all: unset; }",
		);
		expect(result.computed).toMatchObject({ breakBefore: "page", display: "block" });
		expect(result).toMatchObject({ first: null, pages: ["One", "KTwo"] });
	});
});

test.describe("measurer cascade: layer order", () => {
	test("an unlayered auto beats a more specific layered forced break", async ({ page }) => {
		const result = await read(
			page,
			"@layer a { div.k.k { break-before: page; } } .k { break-before: auto; }",
		);
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("an unlayered auto beats a more specific layered named page", async ({ page }) => {
		const result = await read(page, "@layer a { div.k.k { page: chapter; } } .k { page: auto; }");
		expect(result.computed.page).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("a later layer beats a more specific earlier layer", async ({ page }) => {
		const result = await read(
			page,
			"@layer components, utilities;" +
				"@layer components { div.k { break-before: page; } }" +
				"@layer utilities { .k { break-before: auto; } }",
		);
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("a later layer's forced break beats a more specific earlier keyword", async ({ page }) => {
		const result = await read(
			page,
			"@layer a { div.k.k { break-before: unset; } } @layer b { .k { break-before: page; } }",
		);
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("a layer statement orders the layers ahead of their blocks", async ({ page }) => {
		const result = await read(
			page,
			"@layer b, a; @layer a { .k { break-before: page; } } @layer b { .k { break-before: unset; } }",
		);
		expect(result.computed.breakBefore).toBe("page");
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("a layer's own rules beat its nested layer", async ({ page }) => {
		const result = await read(
			page,
			"@layer a { .k { break-before: page; } @layer n { .k { break-before: unset; } } }",
		);
		expect(result.computed.breakBefore).toBe("page");
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("a dotted name and a nested block name the same layer", async ({ page }) => {
		const result = await read(
			page,
			"@layer a { @layer n { .k { break-before: page; } } }" +
				"@layer b { .k { break-before: auto; } }" +
				"@layer a.n { .k { break-before: revert-layer; } }",
		);
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("!important reverses the layer order", async ({ page }) => {
		const result = await read(
			page,
			"@layer a { .k { page: chapter !important; } } .k { page: unset !important; }",
		);
		expect(result.computed.page).toBe("chapter");
		expect(result).toMatchObject(NAMED);
	});

	test("an !important keyword in a layer beats an unlayered !important forced break", async ({ page }) => {
		const result = await read(
			page,
			"@layer a { .k { break-before: unset !important; } } .k { break-before: page !important; }",
		);
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("revert-layer rolls back one of two anonymous layers", async ({ page }) => {
		const result = await read(
			page,
			"@layer { .k { break-before: page; } } @layer { .k { break-before: revert-layer; } }",
		);
		expect(result.computed.breakBefore).toBe("page");
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("revert-layer !important in a rule rolls back past the style attribute", async ({ page }) => {
		const result = await read(
			page,
			".k { break-before: revert-layer !important; }",
			'<p>One</p><div class="k" style="break-before: page">K</div><p>Two</p>',
		);
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("revert-layer !important in a layer rolls back past unlayered rules", async ({ page }) => {
		const result = await read(
			page,
			"@layer a { .k { break-before: revert-layer !important; } } .k { break-before: page; }",
		);
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("revert-layer in the style attribute rolls back to the rules", async ({ page }) => {
		const result = await read(
			page,
			".k { break-before: page; }",
			'<p>One</p><div class="k" style="break-before: revert-layer">K</div><p>Two</p>',
		);
		expect(result.computed.breakBefore).toBe("page");
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("a layered display: none loses to an unlayered box", async ({ page }) => {
		const result = await read(
			page,
			".ch { page: chapter; } @layer a { div.k.k { display: none; } } .k { display: block; }",
			'<section class="ch">A</section><div class="k">X</div><section class="ch">B</section>',
		);
		expect(result.computed.display).toBe("block");
		expect(result).toMatchObject({ first: "A", pages: ["A", "X", "B"] });
	});
});

// The measurer reads `hidden="until-found"` as display: none, where HTML
// §15.3.1 gives it a box with content-visibility: hidden. It starts no
// segment for the element, and layout places the box from computed style.
test.describe("measurer cascade: hidden attribute", () => {
	test("hidden=until-found keeps its box and its forced break", async ({ page }) => {
		const result = await read(
			page,
			".k { break-before: page; }",
			'<p>One</p><div hidden="until-found" class="k">K</div><p>Two</p>',
		);
		expect(result.computed).toMatchObject({ breakBefore: "page", display: "block" });
		expect(result.pages).toEqual(["One", "KTwo"]);
	});

	test("hidden=until-found keeps its box between two named pages", async ({ page }) => {
		const result = await read(
			page,
			".ch { page: chapter; }",
			'<section class="ch">A</section><div hidden="UNTIL-FOUND" class="k">X</div><section class="ch">B</section>',
		);
		expect(result.computed.display).toBe("block");
		expect(result.pages).toEqual(["A", "X", "B"]);
	});

	test("hidden with any other value generates no box", async ({ page }) => {
		const result = await read(
			page,
			".ch { page: chapter; }",
			'<section class="ch">A</section><div hidden="hidden" class="k">X</div><section class="ch">B</section>',
		);
		expect(result.computed.display).toBe("none");
		expect(result).toMatchObject({ first: null, pages: ["AB"] });
	});
});

test.describe("measurer cascade: substitution functions", () => {
	test("var() that resolves to auto forces no break", async ({ page }) => {
		const result = await read(page, ".k { --bb: auto; break-before: var(--bb); }");
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("var() whose fallback is auto names no page", async ({ page }) => {
		const result = await read(page, ".k { page: var(--nope, auto); }");
		expect(result.computed.page).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("var() that resolves to a forced break is left to computed style", async ({ page }) => {
		const result = await read(page, ".k { --bb: page; break-before: var(--bb); }");
		expect(result.computed.breakBefore).toBe("page");
		expect(result).toMatchObject({ first: null, pages: ["One", "KTwo"] });
	});

	test("var() that resolves to a page name is left to computed style", async ({ page }) => {
		const result = await read(page, ".k { --name: chapter; page: var(--name); }");
		expect(result.computed.page).toBe("chapter");
		expect(result).toMatchObject({
			first: null,
			pages: ["One", "K", "Two"],
			names: [null, "chapter", null],
		});
	});

	test("var() that loses the cascade leaves the forced break", async ({ page }) => {
		const result = await read(
			page,
			".k { --bb: auto; break-before: var(--bb); } div.k { break-before: page; }",
		);
		expect(result).toMatchObject(BREAK_BEFORE);
	});
});

test.describe("measurer cascade: nested rules", () => {
	test("a nested rule's auto beats its parent's forced break", async ({ page }) => {
		const result = await read(page, ".k { break-before: page; &.k { break-before: auto; } }");
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("a nested rule's forced break beats its parent's keyword", async ({ page }) => {
		const result = await read(page, ".k { break-before: unset; &.k { break-before: page; } }");
		expect(result.computed.breakBefore).toBe("page");
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("a nested rule's named page beats its parent's keyword", async ({ page }) => {
		const result = await read(page, ".k { page: unset; &.k { page: chapter; } }");
		expect(result).toMatchObject(NAMED);
	});

	test("the nesting selector stands for the parent's selector list", async ({ page }) => {
		const result = await read(
			page,
			".nomatch, p.k { &.k { break-before: page; } } .nomatch, div { &.k { page: chapter; } }",
		);
		expect(result.computed).toMatchObject({ breakBefore: "auto", page: "chapter" });
		expect(result).toMatchObject(NAMED);
	});

	test("a rule nested two deep reads both parents", async ({ page }) => {
		const result = await read(
			page,
			"div { &.k { &:not(.x) { break-before: page; } } } p { &.k { &:not(.x) { page: chapter; } } }",
		);
		expect(result.computed).toMatchObject({ breakBefore: "page", page: "auto" });
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("declarations in a nested @media take the parent's selector", async ({ page }) => {
		const result = await read(page, ".k { @media all { break-before: page; } }");
		expect(result.computed.breakBefore).toBe("page");
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("declarations in a nested @media that does not match are skipped", async ({ page }) => {
		const result = await read(
			page,
			".k { break-before: page; @media (min-width: 999999px) { break-before: auto; } }",
		);
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("a declaration after a nested rule beats the one before it", async ({ page }) => {
		const result = await read(
			page,
			".k { break-before: page; .x & { color: red; } break-before: auto; }",
		);
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("an ampersand in an attribute value is not the nesting selector", async ({ page }) => {
		const result = await read(
			page,
			'.k { &[data-x="a&b"] { break-before: page; } }',
			'<p>One</p><div class="k" data-x="a&amp;b">K</div><p>Two</p>',
		);
		expect(result.computed.breakBefore).toBe("page");
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("a nested rule's display: block beats its parent's none", async ({ page }) => {
		const result = await read(
			page,
			".ch { page: chapter; } .k { display: none; &.k { display: block; } }",
			'<section class="ch">A</section><div class="k">X</div><section class="ch">B</section>',
		);
		expect(result.computed.display).toBe("block");
		expect(result).toMatchObject({ first: "A", pages: ["A", "X", "B"] });
	});
});

test.describe("measurer cascade: rules it cannot evaluate", () => {
	test("a rule in an @scope that does not match forces no break", async ({ page }) => {
		const result = await read(page, "@scope (.nomatch) { .k { break-before: page; } }");
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("a rule in an @scope that does not match names no page", async ({ page }) => {
		const result = await read(page, "@scope (.nomatch) { .k { page: chapter; } }");
		expect(result.computed.page).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("a scoped auto that may beat an unscoped forced break forces none", async ({ page }) => {
		const result = await read(
			page,
			"@scope (.k) { :scope { break-before: auto; } } .k { break-before: page; }",
		);
		expect(result.computed.breakBefore).toBe("auto");
		expect(result).toMatchObject(UNBROKEN);
	});

	test("a scoped forced break is left to computed style", async ({ page }) => {
		const result = await read(page, "@scope (.k) { :scope { break-before: page; } }");
		expect(result.computed.breakBefore).toBe("page");
		expect(result).toMatchObject({ first: null, pages: ["One", "KTwo"] });
	});

	test("a more specific rule outside the @scope still forces its break", async ({ page }) => {
		const result = await read(
			page,
			"@scope (.nomatch) { .k { break-before: auto; } } div.k { break-before: page; }",
		);
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("a scoped rule for another element leaves the forced break", async ({ page }) => {
		const result = await read(
			page,
			"@scope (.nomatch) { p { break-before: auto; } } .k { break-before: page; }",
		);
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("a container query's auto that may beat a forced break forces none", async ({ page }) => {
		const result = await read(
			page,
			".k { break-before: page; } @container (min-width: 1px) { .k { break-before: auto; } }",
		);
		expect(result.computed.breakBefore).toBe("page");
		expect(result).toMatchObject({ first: null, pages: ["One", "KTwo"] });
	});

	test("a rule in @starting-style is not read", async ({ page }) => {
		const result = await read(
			page,
			".k { break-before: page; } @starting-style { .k { break-before: auto; } }",
		);
		expect(result.computed.breakBefore).toBe("page");
		expect(result).toMatchObject(BREAK_BEFORE);
	});
});
