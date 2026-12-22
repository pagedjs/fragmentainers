import { test, expect } from "../browser-fixture.js";

/**
 * Break a 300px table over 200px pages and read the box of `.main`, the cell
 * in its second column, on each page.
 *
 * @param {import("@playwright/test").Page} page
 * @param {string} rows
 * @returns {Promise<{ unbroken: number[], pages: number[][] }>} `[left, width]`
 *   within the page, and in the same table laid out by the browser alone.
 */
function mainColumn(page, rows) {
	return page.evaluate(async (rows) => {
		const { Fragmenter } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			table { width: 300px; border-spacing: 0; }
			td { padding: 0; }
			p { margin: 0; height: 50px; }
		`);
		const template = document.createElement("template");
		template.innerHTML = `<table>${rows}</table>`;
		const read = (root, cells) => {
			const origin = root.getBoundingClientRect().left;
			const { left, width } = [...cells].at(-1).getBoundingClientRect();
			return [Math.round(left - origin), Math.round(width)];
		};

		const host = document.createElement("div");
		const shadow = host.attachShadow({ mode: "open" });
		shadow.adoptedStyleSheets = [sheet];
		shadow.append(template.content.cloneNode(true));
		document.body.append(host);
		const unbroken = read(host, shadow.querySelectorAll(".main"));
		host.remove();

		const flow = new Fragmenter(template.content, { width: 300, height: 200, styles: [sheet] });
		const pages = [];
		for (const element of flow) {
			document.body.append(element);
			pages.push(read(element, element.querySelectorAll(".main")));
		}
		flow.destroy();
		return { unbroken, pages };
	}, rows);
}

const paragraphs = (count) => "<p>text</p>".repeat(count);

test.describe("Table columns across a break", () => {
	test("keep a width set on a finished cell", async ({ page }) => {
		const { unbroken, pages } = await mainColumn(
			page,
			`<tr><td style="width: 100px">side</td><td class="main">${paragraphs(6)}</td></tr>`,
		);
		expect(unbroken).toEqual([100, 200]);
		expect(pages).toEqual([unbroken, unbroken]);
	});

	test("keep the width a finished cell's content gave them", async ({ page }) => {
		const { unbroken, pages } = await mainColumn(
			page,
			`<tr><td>side</td><td class="main" style="width: 100%">${paragraphs(6)}</td></tr>`,
		);
		expect(pages).toEqual([unbroken, unbroken]);
	});

	test("keep the column of a cell spanning in from an earlier row", async ({ page }) => {
		const { unbroken, pages } = await mainColumn(
			page,
			`<tr><td rowspan="2" style="width: 100px">side</td><td class="main">${paragraphs(2)}</td></tr>
			<tr><td class="main">${paragraphs(4)}</td></tr>`,
		);
		expect(pages).toEqual([unbroken, unbroken]);
	});

	test("size every page's columns from the rows of the whole table", async ({ page }) => {
		const row = (side) => `<tr><td>${side}</td><td class="main">${paragraphs(2)}</td></tr>`;
		const { unbroken, pages } = await mainColumn(
			page,
			[row("side"), row("side"), row("a wider side"), row("side"), row("side")].join(""),
		);
		expect(pages).toEqual([unbroken, unbroken, unbroken]);
	});
});
