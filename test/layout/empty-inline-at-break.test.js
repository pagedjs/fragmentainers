import { test, expect } from "../browser-fixture.js";

// Content box 110px × 160px: nine 12px monospace glyphs to a line, eight
// 20px lines to a page.
const CSS = `
	@page { size: 130px 180px; margin: 10px; }
	body { margin: 0; }
	p { margin: 0; font: 20px/20px monospace; orphans: 1; widows: 1; }
	.filler { height: 140px; }
	.generated { counter-increment: call; }
	.generated::after { content: counter(call); }
	.bare { border-inline-start: 12px solid; }
`;

const lines = (count) => Array.from({ length: count }, (_, i) => `L${i + 1}<br>`).join("");

// The empty inline under test, per variant:
// - native: its ::after stays a browser pseudo, as a handler's generated call does
// - materialized: its ::after becomes a <frag-pseudo> child
// - bare: no generated content, only a border to give it an inline size
const VARIANTS = {
	native: '<span id="call" class="generated" data-frag-native-pseudo-after></span>',
	materialized: '<span id="call" class="generated"></span>',
	bare: '<span id="call" class="bare"></span>',
};

/**
 * Paginate markup holding one `#call` element and report, per page, where the
 * engine put it: in the composed clone, by `sourceOrder.boundary()`, and by
 * `locate()`, with the rendered and laid-out block sizes.
 *
 * @param {import("@playwright/test").Page} page
 * @param {string} html
 * @returns {Promise<{ located: number[], pages: object[] }>}
 */
async function paginate(page, html) {
	return page.evaluate(
		async ({ html, css }) => {
			const { Fragmenter, PageResolver } = await import("/src/index.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");
			const { locate } = await import("/src/fragmentation.js");
			let context = null;
			class Capture extends LayoutHandler {
				init() {
					context = this.context;
				}
			}
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(css);
			const source = document.createElement("template");
			source.innerHTML = html;
			const call = source.content.getElementById("call");

			const original = Fragmenter.handlers;
			Fragmenter.handlers = [...original, Capture];
			const flow = new Fragmenter(source.content, {
				resolver: PageResolver.fromStyleSheets([sheet]),
				styles: [sheet],
			});
			const boxes = [];
			try {
				const elements = [...flow];
				const fragments = flow.fragments;
				const pages = elements.map((element, index) => {
					const fragment = fragments[index];
					const { inlineSize, blockSize } = fragment.constraints.contentArea;
					const box = document.createElement("div");
					box.style.cssText = `width:${inlineSize}px;height:${blockSize}px`;
					box.appendChild(element);
					document.body.appendChild(box);
					boxes.push(box);
					const top = element.getBoundingClientRect().top;
					const clones = element.querySelectorAll("#call");
					return {
						calls: clones.length,
						// The call's own line, counted from the top of the page. A glyph
						// box overhangs its 20px line box, so the quotient is rounded.
						callLine: clones.length
							? Math.abs(Math.round((clones[0].getBoundingClientRect().top - top) / 20))
							: null,
						// One 12px glyph of generated content, or the bare inline's border.
						callInlineSize: clones.length ? clones[0].getBoundingClientRect().width : null,
						// Block boxes tile their line boxes; scrollHeight would add the
						// last line's glyph overhang.
						renderedBlockSize: Math.max(
							...[...element.children].map((child) => child.getBoundingClientRect().bottom - top),
						),
						fragmentBlockSize: fragment.blockSize,
						fragmentainerBlockSize: blockSize,
						resumesAtOrAfterCall: fragment.breakToken
							? context.sourceOrder.boundary(fragment.breakToken).isAtOrAfter(call)
							: null,
					};
				});
				return { located: locate(fragments, call).map((location) => location.index), pages };
			} finally {
				Fragmenter.handlers = original;
				for (const box of boxes) box.remove();
				flow.destroy();
			}
		},
		{ html, css: CSS },
	);
}

/**
 * Paginate markup and report, for every source element carrying `data-m`,
 * the pages that compose a clone of it, the page
 * `sourceOrder.boundary()` puts its start on, and the pages `locate()`
 * names, with the text and block sizes of each page.
 *
 * @param {import("@playwright/test").Page} page
 * @param {string} html
 * @returns {Promise<{ sourceText: string, pages: object[], marks: Record<string, { composed: number[], clones: number, starts: number[], located: number[] }> }>}
 */
async function paginateMarked(page, html) {
	return page.evaluate(
		async ({ html, css }) => {
			const { Fragmenter, PageResolver } = await import("/src/index.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");
			const { locate } = await import("/src/fragmentation.js");
			let context = null;
			class Capture extends LayoutHandler {
				init() {
					context = this.context;
				}
			}
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(css);
			const source = document.createElement("template");
			source.innerHTML = html;
			const marked = [...source.content.querySelectorAll("[data-m]")];
			const squash = (text) => text.replace(/\s+/g, "");
			const sourceText = squash(source.content.textContent);

			const original = Fragmenter.handlers;
			Fragmenter.handlers = [...original, Capture];
			const flow = new Fragmenter(source.content, {
				resolver: PageResolver.fromStyleSheets([sheet]),
				styles: [sheet],
			});
			const boxes = [];
			try {
				const elements = [...flow];
				const fragments = flow.fragments;
				const ends = fragments.map((fragment) => context.sourceOrder.boundary(fragment.breakToken));
				const pages = elements.map((element, index) => {
					const fragment = fragments[index];
					const { inlineSize, blockSize } = fragment.constraints.contentArea;
					const box = document.createElement("div");
					box.style.cssText = `width:${inlineSize}px;height:${blockSize}px`;
					box.appendChild(element);
					document.body.appendChild(box);
					boxes.push(box);
					const top = element.getBoundingClientRect().top;
					return {
						text: squash(element.textContent),
						renderedBlockSize: Math.max(
							...[...element.children].map((child) => child.getBoundingClientRect().bottom - top),
						),
						fragmentBlockSize: fragment.blockSize,
						fragmentainerBlockSize: blockSize,
					};
				});
				const marks = {};
				for (const el of marked) {
					const counts = elements.map(
						(element) => element.querySelectorAll(`[data-m="${el.dataset.m}"]`).length,
					);
					marks[el.dataset.m] = {
						composed: counts.flatMap((count, index) => (count ? [index] : [])),
						clones: counts.reduce((sum, count) => sum + count, 0),
						// The containment pattern docs/handlers.md gives for a node's page.
						starts: fragments.flatMap((_, index) =>
							(!ends[index - 1] || ends[index - 1].isAtOrAfter(el)) && !ends[index]?.isAtOrAfter(el)
								? [index]
								: [],
						),
						located: locate(fragments, el).map((location) => location.index),
					};
				}
				return { sourceText, pages, marks };
			} finally {
				Fragmenter.handlers = original;
				for (const box of boxes) box.remove();
				flow.destroy();
			}
		},
		{ html, css: CSS },
	);
}

/**
 * Every page renders as tall as it was laid out, no text is lost, and each
 * marked element is composed on the pages named: exactly once for an empty
 * inline, where `boundary()` and `locate()` name the same page.
 *
 * @param {Awaited<ReturnType<typeof paginateMarked>>} result
 * @param {Record<string, number[]>} expected - Composed pages per mark
 */
function expectComposedOn(result, expected) {
	expect(result.pages.map((entry) => entry.text).join("")).toBe(result.sourceText);
	for (const entry of result.pages) {
		expect(entry.renderedBlockSize).toBeLessThanOrEqual(entry.fragmentainerBlockSize);
		expect(entry.renderedBlockSize).toBe(entry.fragmentBlockSize);
	}
	for (const [id, pages] of Object.entries(expected)) {
		const mark = result.marks[id];
		expect(mark.composed, `${id} composed`).toEqual(pages);
		expect(mark.clones, `${id} clones`).toBe(pages.length);
		expect(mark.starts, `${id} boundary`).toEqual(pages.slice(0, 1));
		expect(mark.located, `${id} locate`).toEqual(pages);
	}
}

function expectRendersAsLaidOut(result) {
	for (const entry of result.pages) {
		if (entry.calls) expect(entry.callInlineSize).toBeCloseTo(12, 0);
		expect(entry.renderedBlockSize).toBeLessThanOrEqual(entry.fragmentainerBlockSize);
		expect(entry.renderedBlockSize).toBe(entry.fragmentBlockSize);
	}
}

for (const [variant, call] of Object.entries(VARIANTS)) {
	test.describe(`empty inline at a break (${variant})`, () => {
		// Generated content is a box the line breaker wraps with the text after
		// it. A bare empty inline has nothing to wrap: the browser leaves it at
		// the end of the line before a soft wrap, past the line's edge if need be.
		const wraps = variant !== "bare";
		const callPage = wraps ? 1 : 0;

		test("after the space at the wrap that ends a full page of its paragraph", async ({ page }) => {
			const result = await paginate(page, `<p>${lines(7)}BBBBBBBBB ${call}tail<br>M2<br>M3</p>`);
			expect(result.pages.map((entry) => entry.calls)).toEqual(wraps ? [0, 1] : [1, 0]);
			expect(result.pages[callPage].callLine).toBe(wraps ? 0 : 7);
			expect(result.pages[0].resumesAtOrAfterCall).toBe(wraps);
			expect(result.located).toEqual([callPage]);
			expect(result.pages.map((entry) => entry.fragmentBlockSize)).toEqual([160, 60]);
			expectRendersAsLaidOut(result);
		});

		test("after the space at the wrap that ends a page begun by another block", async ({ page }) => {
			const result = await paginate(
				page,
				`<div class="filler"></div><p>BBBBBBBBB ${call}tail<br>M2<br>M3</p>`,
			);
			expect(result.pages.map((entry) => entry.calls)).toEqual(wraps ? [0, 1] : [1, 0]);
			expect(result.pages[0].resumesAtOrAfterCall).toBe(wraps);
			expect(result.located).toEqual([callPage]);
			expect(result.pages.map((entry) => entry.fragmentBlockSize)).toEqual([160, 60]);
			expectRendersAsLaidOut(result);
		});

		test("first on the line after a forced line break that ends the page", async ({ page }) => {
			const result = await paginate(page, `<p>${lines(8)}${call}tail<br>M2<br>M3</p>`);
			expect(result.pages.map((entry) => entry.calls)).toEqual([0, 1]);
			expect(result.pages[1].callLine).toBe(0);
			expect(result.pages[0].resumesAtOrAfterCall).toBe(true);
			expect(result.located).toEqual([1]);
			expect(result.pages.map((entry) => entry.fragmentBlockSize)).toEqual([160, 60]);
			expectRendersAsLaidOut(result);
		});

		// A bare empty inline has no content to hold a line: it stays at the end
		// of the wrapped line, ahead of the <br>.
		const whenGenerated = variant === "bare" ? () => {} : test;
		whenGenerated("on a line of its own between the wrap and a forced line break", async ({ page }) => {
			const result = await paginate(page, `<p>${lines(7)}BBBBBBBBB ${call}<br>M1<br>M2</p>`);
			expect(result.pages.map((entry) => entry.calls)).toEqual([0, 1]);
			expect(result.pages[1].callLine).toBe(0);
			expect(result.pages[0].resumesAtOrAfterCall).toBe(true);
			expect(result.located).toEqual([1]);
			expect(result.pages.map((entry) => entry.fragmentBlockSize)).toEqual([160, 60]);
			expectRendersAsLaidOut(result);
		});

		test("mid-line on the last line of the page", async ({ page }) => {
			const result = await paginate(page, `<p>${lines(7)}AAA ${call}BB<br>M2<br>M3</p>`);
			expect(result.pages.map((entry) => entry.calls)).toEqual([1, 0]);
			expect(result.pages[0].callLine).toBe(7);
			expect(result.pages[0].resumesAtOrAfterCall).toBe(false);
			expect(result.located).toEqual([0]);
			expect(result.pages.map((entry) => entry.fragmentBlockSize)).toEqual([160, 40]);
			expectRendersAsLaidOut(result);
		});

		test("at the very start of a paragraph that breaks later", async ({ page }) => {
			const result = await paginate(page, `<p>${call}AAA<br>${lines(9)}</p>`);
			expect(result.pages.map((entry) => entry.calls)).toEqual([1, 0]);
			expect(result.pages[0].callLine).toBe(0);
			expect(result.pages[0].resumesAtOrAfterCall).toBe(false);
			expect(result.located).toEqual([0]);
			expect(result.pages.map((entry) => entry.fragmentBlockSize)).toEqual([160, 40]);
			expectRendersAsLaidOut(result);
		});

		test("before the space at the wrap that ends the page", async ({ page }) => {
			const result = await paginate(page, `<p>${lines(7)}BBBBBBBB${call} tail<br>M2<br>M3</p>`);
			expect(result.pages.map((entry) => entry.calls)).toEqual([1, 0]);
			expect(result.pages[0].callLine).toBe(7);
			expect(result.pages[0].resumesAtOrAfterCall).toBe(false);
			expect(result.located).toEqual([0]);
			expect(result.pages.map((entry) => entry.fragmentBlockSize)).toEqual([160, 60]);
			expectRendersAsLaidOut(result);
		});

		test("at the very end of a paragraph that broke earlier", async ({ page }) => {
			const result = await paginate(page, `<p>${lines(9)}AAA${call}</p>`);
			expect(result.pages.map((entry) => entry.calls)).toEqual([0, 1]);
			expect(result.pages[1].callLine).toBe(1);
			expect(result.pages[0].resumesAtOrAfterCall).toBe(true);
			expect(result.located).toEqual([1]);
			expect(result.pages.map((entry) => entry.fragmentBlockSize)).toEqual([160, 40]);
			expectRendersAsLaidOut(result);
		});
	});
}

// The empty inline is the last child of an inline whose text ends at the
// break offset. At a soft wrap the browser keeps it, and the inline's box,
// on the line before the break. After a forced line break it starts the next
// line, and the inline has a box there to hold it.
const LAST_CHILDREN = {
	"zero-size anchor": '<a data-m="c" id="x"></a>',
	"bordered span": '<span data-m="c" class="bare"></span>',
	"padded span": '<span data-m="c" style="background:red;padding:0 4px"></span>',
	"anchor in an empty span": '<span data-m="s"><a data-m="c" id="x"></a></span>',
	"two anchors": '<a data-m="c" id="x"></a><a data-m="d" id="y"></a>',
};

for (const [variant, call] of Object.entries(LAST_CHILDREN)) {
	const ids = [...call.matchAll(/data-m="(\w)"/g)].map((match) => match[1]);
	const emptiesOn = (index) => Object.fromEntries(ids.map((id) => [id, [index]]));

	test.describe(`empty inline that closes an inline at a break (${variant})`, () => {
		test("after the inline's trailing space", async ({ page }) => {
			const result = await paginateMarked(
				page,
				`<p>${lines(7)}<em data-m="e">BBBBBBBB ${call}</em>tail<br>M2</p>`,
			);
			expect(result.pages.map((entry) => entry.text)).toEqual(["L1L2L3L4L5L6L7BBBBBBBB", "tailM2"]);
			expectComposedOn(result, { ...emptiesOn(0), e: [0] });
		});

		test("at a wrap inside a word", async ({ page }) => {
			const result = await paginateMarked(
				page,
				`<p style="overflow-wrap:anywhere">${lines(7)}<em data-m="e">BBBBBBBBB${call}</em>tailtail<br>M2</p>`,
			);
			expect(result.pages.map((entry) => entry.text)).toEqual(["L1L2L3L4L5L6L7BBBBBBBBB", "tailtailM2"]);
			expectComposedOn(result, { ...emptiesOn(0), e: [0] });
		});

		test("two inlines deep, after their trailing space", async ({ page }) => {
			const result = await paginateMarked(
				page,
				`<p>${lines(7)}<em data-m="e"><strong data-m="g">BBBBBBBB ${call}</strong></em>tail<br>M2</p>`,
			);
			expectComposedOn(result, { ...emptiesOn(0), e: [0], g: [0] });
		});

		test("after a forced line break in the inline", async ({ page }) => {
			const result = await paginateMarked(
				page,
				`<p>${lines(7)}<em data-m="e">BBBB<br>${call}</em>tail<br>M2</p>`,
			);
			expect(result.pages.map((entry) => entry.text)).toEqual(["L1L2L3L4L5L6L7BBBB", "tailM2"]);
			expectComposedOn(result, { ...emptiesOn(1), e: [0, 1] });
		});

		test("two inlines deep, after a forced line break", async ({ page }) => {
			const result = await paginateMarked(
				page,
				`<p>${lines(7)}<em data-m="e"><strong data-m="g">BBBB<br>${call}</strong></em>tail<br>M2</p>`,
			);
			expectComposedOn(result, { ...emptiesOn(1), e: [0, 1], g: [0, 1] });
		});

		test("when the inline ends its paragraph at the end of the page", async ({ page }) => {
			const result = await paginateMarked(
				page,
				`<p>${lines(7)}<em data-m="e">BBBBBBBB ${call}</em></p><p>next</p>`,
			);
			expectComposedOn(result, { ...emptiesOn(0), e: [0] });
		});
	});
}

test.describe("empty inline beside an inline at a break", () => {
	test("before the trailing space of the inline that ends the page", async ({ page }) => {
		const result = await paginateMarked(
			page,
			`<p>${lines(7)}<em data-m="e">BBBBBBBB<a data-m="c" id="x"></a> </em>tail<br>M2</p>`,
		);
		expectComposedOn(result, { c: [0], e: [0] });
	});

	test("directly in the paragraph, after an inline that ends the page", async ({ page }) => {
		const result = await paginateMarked(
			page,
			`<p>${lines(7)}<em data-m="e">BBBBBBBB </em><a data-m="c" id="x"></a>tail<br>M2</p>`,
		);
		expectComposedOn(result, { c: [0], e: [0] });
	});

	test("first in the inline that starts the next page", async ({ page }) => {
		const result = await paginateMarked(
			page,
			`<p>${lines(7)}BBBBBBBB <em data-m="e"><a data-m="c" id="x"></a>tail</em><br>M2</p>`,
		);
		expectComposedOn(result, { c: [1], e: [1] });
	});

	test("after a forced line break that closes the inline before it", async ({ page }) => {
		const result = await paginateMarked(
			page,
			`<p>${lines(7)}<em data-m="e">BBBB<br></em><a data-m="c" id="x"></a>tail<br>M2</p>`,
		);
		expectComposedOn(result, { c: [1], e: [0] });
	});
});

// A box with no content of its own still takes inline space. Where it sits
// decides how the lines around the break wrap, so the composed page has to
// keep it on the side of the break the source layout drew it on.
test.describe("empty inline with a box at a break", () => {
	test("stays at the end of the wrapped line it fits on", async ({ page }) => {
		const result = await paginateMarked(
			page,
			`<p>${lines(7)}BBBBBBB <span data-m="c" class="bare"></span>tailtail<br>M2</p>`,
		);
		expect(result.pages.map((entry) => entry.text)).toEqual(["L1L2L3L4L5L6L7BBBBBBB", "tailtailM2"]);
		expectComposedOn(result, { c: [0] });
	});

	for (const [name, box] of Object.entries({
		bordered: '<span data-m="c" class="bare"></span>',
		padded: '<span data-m="c" style="padding:0 6px;background:red"></span>',
	})) {
		test(`${name}: starts the line after a forced line break, ahead of a collapsed space`, async ({ page }) => {
			const result = await paginateMarked(page, `<p>${lines(8)}${box} tail<br>M2</p>`);
			expect(result.pages.map((entry) => entry.text)).toEqual(["L1L2L3L4L5L6L7L8", "tailM2"]);
			expect(result.pages.map((entry) => entry.fragmentBlockSize)).toEqual([160, 40]);
			expectComposedOn(result, { c: [1] });
		});
	}

	test("starts the line after a forced line break, between source line breaks", async ({ page }) => {
		const result = await paginateMarked(
			page,
			`<p>${lines(8)}\n<span data-m="c" class="bare"></span>\n tail<br>M2</p>`,
		);
		expect(result.pages.map((entry) => entry.fragmentBlockSize)).toEqual([160, 40]);
		expectComposedOn(result, { c: [1] });
	});

	test("starts the line after a forced line break, inside an inline that closes on white space", async ({ page }) => {
		const result = await paginateMarked(
			page,
			`<p>${lines(7)}<em data-m="e"><strong data-m="g">L8<br><span data-m="c" class="bare"></span> </strong></em>tail<br>M2</p>`,
		);
		expect(result.pages.map((entry) => entry.fragmentBlockSize)).toEqual([160, 40]);
		expectComposedOn(result, { c: [1], e: [0, 1], g: [0, 1] });
	});

	test("starts the line after a preserved line break", async ({ page }) => {
		const result = await paginateMarked(
			page,
			`<p style="white-space:pre-line">${lines(7)}L8\n<span data-m="c" class="bare"></span> tail<br>M2</p>`,
		);
		expect(result.pages.map((entry) => entry.fragmentBlockSize)).toEqual([160, 40]);
		expectComposedOn(result, { c: [1] });
	});
});
