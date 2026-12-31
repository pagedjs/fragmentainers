import { test, expect } from "../browser-fixture.js";

/**
 * Compose `html` in 200×100 pages with 20px lines, and describe each page's
 * marked elements by the attributes that shape the accessibility tree. An
 * owned id is given as the tag and text of the element that has it.
 */
async function compose(page, html, css = "") {
	return page.evaluate(
		async ({ html, css }) => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				* { margin: 0; padding: 0; }
				table { border-spacing: 0; }
				p, li, td, th, h2 { font: 10px/20px monospace; }
				${css}
			`);
			document.adoptedStyleSheets.push(sheet);
			const template = document.createElement("template");
			template.innerHTML = html;
			const flow = new Fragmenter(template.content, { width: 200, height: 100, styles: [sheet] });
			const pages = [...flow];
			document.body.append(...pages);
			const ids = pages.flatMap((el) => [...el.querySelectorAll("[id]")].map(({ id }) => id));
			const text = (id) => {
				const el = document.getElementById(id);
				return el && `${el.localName}:${el.textContent.trim()}`;
			};
			const describe = (el) => ({
				tag: el.localName,
				id: el.id || null,
				role: el.getAttribute("role"),
				owns: (el.getAttribute("aria-owns") ?? "").split(" ").filter(Boolean).map(text),
			});
			return {
				unique: new Set(ids).size === ids.length,
				pages: pages.map((el) =>
					[...el.querySelectorAll("[data-t], [data-t] :is(li, tr, tbody)")].map(describe),
				),
			};
		},
		{ html, css },
	);
}

const lines = (count) => Array.from({ length: count }, (_, i) => `l${i + 1}`).join("<br>");
const rows = (count) => "<tr><td>x</td></tr>".repeat(count);

test.describe("Split elements in the accessibility tree", () => {
	test("each fragment is numbered and owns the next", async ({ page }) => {
		const { pages, unique } = await compose(page, `<p data-t id="intro">${lines(12)}</p>`);
		expect(unique).toBe(true);
		expect(pages).toEqual([
			[{ tag: "p", id: "intro", role: null, owns: ["p:l6l7l8l9l10"] }],
			[{ tag: "p", id: "intro~2", role: "generic", owns: ["p:l11l12"] }],
			[{ tag: "p", id: "intro~3", role: "generic", owns: [] }],
		]);
	});

	test("what the author's aria-owns names stays on the first fragment", async ({ page }) => {
		const { pages } = await compose(
			page,
			`<h2 data-t aria-owns="extra">${lines(7)}</h2><p id="extra">more</p>`,
		);
		expect(pages[0][0].owns).toEqual(["p:more", "h2:l6l7"]);
		expect(pages[1][0].owns).toEqual([]);
	});

	for (const [label, html] of [
		["a generic box", `<section data-t id="s">${"<p>x</p>".repeat(6)}</section>`],
		["an element with an author role", `<p data-t id="s" role="note">${lines(8)}</p>`],
		["a presentational table", `<table data-t id="s" role="presentation">${rows(7)}</table>`],
	]) {
		test(`${label} is numbered but not joined`, async ({ page }) => {
			const { pages, unique } = await compose(page, html);
			expect(unique).toBe(true);
			for (const el of pages.flat()) expect(el.owns).toEqual([]);
			expect(pages[1][0].id).toBe("s~2");
			expect(pages[1][0].role).toBe(pages[0][0].role);
		});
	}

	test("the first list owns the items that start later", async ({ page }) => {
		const { pages, unique } = await compose(
			page,
			`<ol data-t id="list"><li>a</li><li>b</li><li>c</li><li>${lines(4)}</li>` +
				'<li id="five">f</li><li>g</li></ol>',
		);
		expect(unique).toBe(true);
		const [first, ...items] = pages[0];
		expect(first.owns).toEqual(["li:f", "li:g"]);
		expect(items.at(-1).owns).toEqual(["li:l3l4"]);
		const [rest, split, five] = pages[1];
		expect(rest).toEqual({ tag: "ol", id: "list~2", role: null, owns: [] });
		expect(split.role).toBe("generic");
		expect(five).toMatchObject({ id: "five", role: null });
	});

	test("the first table owns the rows and row groups that start later", async ({ page }) => {
		const { pages, unique } = await compose(
			page,
			`<table data-t><tbody>${rows(6)}</tbody><tbody>${rows(2)}</tbody></table>`,
		);
		expect(unique).toBe(true);
		const [table, body] = pages[0];
		expect(table).toMatchObject({ role: "table", owns: ["tbody:xx"] });
		expect(body.owns).toEqual(["tr:x"]);
		expect(pages[1].map(({ tag, role }) => [tag, role])).toEqual([
			["table", "table"],
			["tbody", null],
			["tr", null],
			["tbody", null],
			["tr", null],
			["tr", null],
		]);
	});

	test("a box that ended earlier has no semantics where only its place is held", async ({ page }) => {
		for (const html of [
			`<table><tr><td data-t id="a">a</td><td>${lines(12)}</td></tr></table>`,
			`<div style="display:flex"><p data-t id="a">a</p><p>${lines(12)}</p></div>`,
		]) {
			const { pages } = await compose(page, html);
			expect(pages.flat().map(({ id, role }) => [id, role])).toEqual([
				["a", null],
				["a~2", "generic"],
				["a~3", "generic"],
			]);
		}
	});

	test("a cell spanning in from an earlier page only holds its columns", async ({ page }) => {
		const { pages, unique } = await compose(
			page,
			`<table><tr><td data-t id="c" rowspan="12">c</td><td>x</td></tr>${rows(11)}</table>`,
		);
		expect(unique).toBe(true);
		expect(pages.map(([cell]) => [cell.id, cell.role])).toEqual([
			["c", null],
			["c~2", "generic"],
			["c~3", "generic"],
		]);
	});

	test("columns join like pages", async ({ page }) => {
		const { pages, unique } = await compose(
			page,
			`<div class="mc"><p data-t id="p">${lines(8)}</p></div>`,
			".mc { columns: 2; height: 80px; }",
		);
		expect(unique).toBe(true);
		const [first, second] = pages.flat();
		expect(first).toMatchObject({ id: "p", owns: [expect.stringMatching(/^p:.*l8$/)] });
		expect(second).toMatchObject({ id: "p~2", role: "generic" });
	});

	for (const [label, html, css] of [
		["in a paragraph", `<p>a<em data-t id="em">${lines(12)}</em></p>`],
		["directly in columns", `<div class="mc">a<em data-t id="em">${lines(16)}</em></div>`, ".mc { columns: 2; font: 10px/20px monospace; }"],
	]) {
		test(`an inline element ${label} is numbered`, async ({ page }) => {
			const { pages, unique } = await compose(page, html, css);
			expect(unique).toBe(true);
			expect(pages.flat().slice(0, 2).map(({ id }) => id)).toEqual(["em", "em~2"]);
		});
	}

	test("a repeated header is hidden and numbered", async ({ page }) => {
		await page.emulateMedia({ media: "print" });
		const result = await page.evaluate(async () => {
			const { Fragmenter, ConstraintSpace } = await import("/src/index.js");
			const constraintSpace = new ConstraintSpace({
				availableInlineSize: 200,
				availableBlockSize: 100,
				fragmentainerBlockSize: 100,
				blockFragmentationType: "page",
			});
			const template = document.createElement("template");
			template.innerHTML =
				'<table style="line-height:20px"><thead><tr><th id="h"><a href="#x">H</a>' +
				'<svg width="1" height="1"><rect id="r"/></svg></th></tr></thead>' +
				`<tbody>${"<tr><td>x</td></tr>".repeat(8)}</tbody></table>`;
			const pages = [...new Fragmenter(template.content, { constraintSpace })];
			document.body.append(...pages);
			return pages.map((el) => ({
				hidden: el.querySelector("thead").getAttribute("aria-hidden"),
				ids: [...el.querySelectorAll("thead [id]")].map(({ id }) => id),
				interactivity: getComputedStyle(el.querySelector("a")).interactivity,
			}));
		});
		expect(result[0]).toEqual({ hidden: null, ids: ["h", "r"], interactivity: "auto" });
		expect(result[1]).toEqual({ hidden: "true", ids: ["h~2", "r"], interactivity: "inert" });
	});

	for (const [label, order] of [
		["before", (tfoot, tbody) => tfoot + tbody],
		["after", (tfoot, tbody) => tbody + tfoot],
	]) {
		test(`a footer ${label} the rows is repeated under them on every page`, async ({ page }) => {
			const sections = order(
				'<tfoot><tr><td id="f" style="height:20px">F</td></tr></tfoot>',
				`<tbody>${'<tr><td style="height:20px">x</td></tr>'.repeat(8)}</tbody>`,
			);
			const result = await page.evaluate(async (sections) => {
				const { Fragmenter, ConstraintSpace } = await import("/src/index.js");
				const constraintSpace = new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 100,
					fragmentainerBlockSize: 100,
					blockFragmentationType: "page",
				});
				const template = document.createElement("template");
				template.innerHTML =
					`<table cellspacing="0" cellpadding="0"><thead><tr><td style="height:20px">H</td></tr></thead>${sections}</table>`;
				const pages = [...new Fragmenter(template.content, { constraintSpace })];
				document.body.append(...pages);
				return pages.map((el) => {
					const tfoot = el.querySelector("tfoot");
					return {
						rows: el.querySelectorAll("tbody tr").length,
						top: tfoot.getBoundingClientRect().top - el.getBoundingClientRect().top,
						hidden: tfoot.getAttribute("aria-hidden"),
						id: tfoot.querySelector("td").id,
					};
				});
			}, sections);
			expect(result).toEqual([
				{ rows: 3, top: 80, hidden: null, id: "f" },
				{ rows: 3, top: 80, hidden: "true", id: "f~2" },
				{ rows: 2, top: 60, hidden: "true", id: "f~3" },
			]);
		});
	}

	test("a forced break after the last row group makes no page for the footer", async ({ page }) => {
		const text = await page.evaluate(async () => {
			const { Fragmenter, ConstraintSpace } = await import("/src/index.js");
			const constraintSpace = new ConstraintSpace({
				availableInlineSize: 200,
				availableBlockSize: 200,
				fragmentainerBlockSize: 200,
				blockFragmentationType: "page",
			});
			const template = document.createElement("template");
			const group = (row) => `<tbody style="break-after:page"><tr><td>${row}</td></tr></tbody>`;
			template.innerHTML = `<table>${group("a")}${group("b")}<tfoot><tr><td>F</td></tr></tfoot></table>`;
			return [...new Fragmenter(template.content, { constraintSpace })].map((el) => el.textContent);
		});
		expect(text).toEqual(["aF", "bF"]);
	});

	test("a row too tall for the header and footer is placed between them", async ({ page }) => {
		const text = await page.evaluate(async () => {
			const { Fragmenter, ConstraintSpace } = await import("/src/index.js");
			const constraintSpace = new ConstraintSpace({
				availableInlineSize: 200,
				availableBlockSize: 200,
				fragmentainerBlockSize: 200,
				blockFragmentationType: "page",
			});
			const template = document.createElement("template");
			template.innerHTML =
				"<table><thead><tr><td>H</td></tr></thead><tfoot><tr><td>F</td></tr></tfoot>" +
				'<tbody><tr><td>a</td></tr><tr><td><div style="height:180px;overflow:auto">b</div></td></tr></tbody></table><p>end</p>';
			return [...new Fragmenter(template.content, { constraintSpace })].map((el) => el.textContent);
		});
		expect(text.slice(0, 2)).toEqual(["HaF", "HbF"]);
		expect(text.at(-1)).toContain("end");
	});
});
