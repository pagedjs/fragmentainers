import { test, expect } from "../browser-fixture.js";
import { readTopLevel } from "../fixtures/top-level-read.js";

const KEYWORDS = ["initial", "inherit", "unset", "revert", "revert-layer"];

// `first` is what the measurer read off the document; `pages` is laid out
// from computed style and comes out right even where the measurer misread.
const UNBROKEN = { first: null, pages: ["OneKTwo"] };
const BREAK_BEFORE = { first: "One", pages: ["One", "KTwo"] };
const NAMED = { first: "One", pages: ["One", "K", "Two"], names: [null, "chapter", null] };

const HIDDEN_RUN = { first: null, pages: ["AB"] };
const SHOWN_RUN = { first: "A", pages: ["A", "X", "B"] };

test.describe("CSS-wide keywords on top-level elements", () => {
	test("all: unset on an empty inline between paragraphs forces no break", async ({ page }) => {
		const html = ["One", "Two", "Three", "Four", "Five"]
			.map((text) => `<p>${text}</p>`)
			.join('<span class="call"></span>');
		const result = await readTopLevel(page, ".call { all: unset; }", html);
		expect(result).toMatchObject({ first: null, pages: ["OneTwoThreeFourFive"] });
	});

	test("all: unset in the style attribute forces no break", async ({ page }) => {
		const result = await readTopLevel(
			page,
			"",
			'<p>One</p><div style="all: unset">K</div><p>Two</p>',
		);
		expect(result).toMatchObject(UNBROKEN);
	});

	for (const property of ["page", "break-before", "break-after"]) {
		for (const keyword of KEYWORDS) {
			test(`${property}: ${keyword} forces no break`, async ({ page }) => {
				const result = await readTopLevel(page, `.k { ${property}: ${keyword}; }`);
				expect(result).toMatchObject(UNBROKEN);
			});
		}
	}

	for (const keyword of KEYWORDS) {
		test(`break-before: ${keyword} cancels a lower-priority forced break`, async ({ page }) => {
			const result = await readTopLevel(
				page,
				`.k { break-before: page; } div.k { break-before: ${keyword}; }`,
			);
			expect(result).toMatchObject(UNBROKEN);
		});

		test(`page: ${keyword} cancels a lower-priority named page`, async ({ page }) => {
			const result = await readTopLevel(
				page,
				`.k { page: chapter; } div.k { page: ${keyword}; }`,
			);
			expect(result).toMatchObject(UNBROKEN);
		});
	}

	test("a named page still forces a break before and after", async ({ page }) => {
		const result = await readTopLevel(page, ".k { page: chapter; }");
		expect(result).toMatchObject(NAMED);
	});

	test("break-before: page still forces a break", async ({ page }) => {
		const result = await readTopLevel(page, ".k { break-before: page; }");
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("a keyword that loses the cascade leaves the forced break", async ({ page }) => {
		const result = await readTopLevel(
			page,
			"div.k { break-before: page; } .k { break-before: unset; }",
		);
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("revert-layer rolls back to the forced break of a lower layer", async ({ page }) => {
		const result = await readTopLevel(
			page,
			"@layer base { .k { break-before: page; } } .k { break-before: revert-layer; }",
		);
		expect(result).toMatchObject(BREAK_BEFORE);
	});

	test("revert-layer rolls back to a lower layer's value that forces no break", async ({ page }) => {
		const result = await readTopLevel(
			page,
			"@layer base { .k { break-before: avoid; } } .k { break-before: revert-layer; }",
		);
		expect(result).toMatchObject(UNBROKEN);
	});

	test("revert-layer rolls back to the named page of a lower layer", async ({ page }) => {
		const result = await readTopLevel(
			page,
			"@layer base { .k { page: chapter; } } .k { page: revert-layer; }",
		);
		expect(result).toMatchObject(NAMED);
	});

	test("display: revert restores the UA display of a hidden element", async ({ page }) => {
		// The datalist generates no box, so the two chapter sections share a page run.
		const result = await readTopLevel(
			page,
			".ch { page: chapter; } .gone { display: block; } datalist.gone { display: revert; }",
			'<section class="ch">A</section><datalist class="gone">X</datalist><section class="ch">B</section>',
		);
		expect(result).toMatchObject(HIDDEN_RUN);
	});

	test("display: revert discards the hidden attribute's hint", async ({ page }) => {
		const result = await readTopLevel(
			page,
			".ch { page: chapter; } .shown { display: revert; }",
			'<section class="ch">A</section><div hidden class="shown">X</div><section class="ch">B</section>',
		);
		expect(result).toMatchObject(SHOWN_RUN);
	});

	test("display: revert-layer falls back to the hidden attribute's hint", async ({ page }) => {
		const result = await readTopLevel(
			page,
			".ch { page: chapter; } .gone { display: revert-layer; }",
			'<section class="ch">A</section><div hidden class="gone">X</div><section class="ch">B</section>',
		);
		expect(result).toMatchObject(HIDDEN_RUN);
	});

	test("display: revert-layer restores a lower layer's display: none", async ({ page }) => {
		const result = await readTopLevel(
			page,
			".ch { page: chapter; } @layer base { .gone { display: none; } } .gone { display: revert-layer; }",
			'<section class="ch">A</section><div class="gone">X</div><section class="ch">B</section>',
		);
		expect(result).toMatchObject(HIDDEN_RUN);
	});

	test("display: unset gives a box to an element a lower-priority rule hides", async ({ page }) => {
		const result = await readTopLevel(
			page,
			".ch { page: chapter; } .shown { display: none; } div.shown { display: unset; }",
			'<section class="ch">A</section><div class="shown">X</div><section class="ch">B</section>',
		);
		expect(result).toMatchObject(SHOWN_RUN);
	});
});
