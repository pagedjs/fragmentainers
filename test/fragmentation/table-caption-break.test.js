import { test, expect } from "../browser-fixture.js";

/** Lay out a filler box and a table in 100px fragmentainers; list what each one shows. */
async function paginate(page, html, options = {}) {
	return page.evaluate(
		async ({ html, asPage }) => {
			const { Fragmenter, ConstraintSpace } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				* { margin: 0; padding: 0; }
				table { border-spacing: 0; }
				td, th, caption, h2 { font: 10px/20px monospace; }
			`);
			const template = document.createElement("template");
			template.innerHTML = html;
			const size = asPage
				? {
						constraintSpace: new ConstraintSpace({
							availableInlineSize: 300,
							availableBlockSize: 100,
							fragmentainerBlockSize: 100,
							blockFragmentationType: "page",
						}),
					}
				: { width: 300, height: 100 };
			const flow = new Fragmenter(template.content, { ...size, styles: [sheet] });
			const pages = [...flow].map((el) =>
				[...el.querySelectorAll("h2, caption, tr, [data-fill]")].map((box) => box.textContent.trim()).join(" "),
			);
			flow.destroy();
			return pages;
		},
		{ html, ...options },
	);
}

const fill = (height) => `<div data-fill style="height: ${height}px">fill</div>`;
const BODY = "<tbody><tr><td>r1</td></tr><tr><td>r2</td></tr><tr><td>r3</td></tr></tbody>";
const HEAD = "<thead><tr><th>head</th></tr></thead>";
const table = (parts) => `<table><caption>cap</caption>${parts}</table>`;

test.describe("A table caption stays with the first row", () => {
	test("the table moves when only its caption fits", async ({ page }) => {
		expect(await paginate(page, fill(70) + table(BODY))).toEqual(["fill", "cap r1 r2 r3"]);
	});

	for (const asPage of [false, true]) {
		test(`the table moves when only its caption and header fit (${asPage ? "page" : "column"})`, async ({ page }) => {
			expect(await paginate(page, fill(50) + table(HEAD + BODY), { asPage })).toEqual([
				"fill",
				"cap head r1 r2 r3",
			]);
		});
	}

	test("a heading that avoids a break after it moves along", async ({ page }) => {
		const html = `${fill(50)}<h2 style="break-after: avoid">title</h2>${table(BODY)}`;
		expect(await paginate(page, html)).toEqual(["fill", "title cap r1 r2 r3"]);
	});

	test("the table stays when a row fits below the caption", async ({ page }) => {
		expect(await paginate(page, fill(50) + table(BODY))).toEqual(["fill cap r1", "r2 r3"]);
	});

	test("a table at the top of a fragmentainer breaks where it must", async ({ page }) => {
		const html = "<table><caption style=\"height: 90px\">cap</caption><tbody><tr><td>r1</td></tr></tbody></table>";
		expect(await paginate(page, html)).toEqual(["cap", "r1"]);
	});
});

test("table groups and captions are laid out in table order", async ({ page }) => {
	const group = (tag, text) => `<${tag}><tr><td>${text}</td></tr></${tag}>`;
	const html = `<table><caption style="caption-side: bottom">end</caption>${group("tfoot", "foot")}${group("tbody", "a")}
		${group("tfoot", "b")}${group("thead", "head")}${group("tbody", "c")}<caption>cap</caption></table>`;
	expect(await paginate(page, html)).toEqual(["cap head a b c", "foot end"]);
	const repeating = `<table><caption style="caption-side: bottom">end</caption>${HEAD}${group("tfoot", "foot")}${BODY}</table>`;
	expect(await paginate(page, repeating, { asPage: true })).toEqual(["head r1 r2 r3 foot", "end"]);
	expect(await paginate(page, `${fill(40)}${repeating}`, { asPage: true })).toEqual(["fill head r1 foot", "head r2 r3 foot end"]);
});
