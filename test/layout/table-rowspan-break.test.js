import { test, expect } from "../browser-fixture.js";

/**
 * Break a table of 20px lines over 100px pages.
 *
 * @param {import("@playwright/test").Page} page
 * @param {string} rows
 * @param {string} [style] - Extra CSS
 * @returns {Promise<{ pages: string[], sizes: number[] }>} Each page's text,
 *   and the block sizes of the first page's rows.
 */
function paginate(page, rows, style = "") {
	return page.evaluate(async ({ rows, style }) => {
		const { Fragmenter } = await import("/src/index.js");
		const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			table { width: 300px; border-spacing: 0; }
			td { padding: 0; font: 10px/20px monospace; vertical-align: top; }
			p { margin: 0; }
			${style}
		`);
		const template = document.createElement("template");
		template.innerHTML = `<table>${rows}</table>`;
		const flow = new Fragmenter(template.content, {
			styles: [sheet],
			constraintSpace: new ConstraintSpace({
				availableInlineSize: 300,
				availableBlockSize: 100,
				fragmentainerBlockSize: 100,
				blockFragmentationType: "page",
			}),
		});
		const pages = [];
		for (const element of flow) {
			pages.push([...element.querySelectorAll("td")].map((cell) => cell.textContent).filter(Boolean).join(" "));
			if (pages.length > 12) break;
		}
		const rowFragments = (fragment) => fragment.childFragments.flatMap((child) =>
			child.node?.isTableRow ? [child] : rowFragments(child),
		);
		const sizes = rowFragments(flow.fragments[0]).map((row) => Math.round(row.blockSize * 10) / 10);
		flow.destroy();
		return { pages, sizes };
	}, { rows, style });
}

/** Row groups of `size` rows, each sharing one cell of `lines` lines. */
function groups(count, size, { lines = 1, first = "", covered = "", cell = "" } = {}) {
	const content = Array.from({ length: lines }, (_, i) => `<p>${i ? `+${i}` : "S"}</p>`).join("");
	return Array.from({ length: count * size }, (_, i) => i % size === 0
		? `<tr style="${first}"><td>${i + 1}</td><td rowspan="${size}" style="${cell}">${content}</td></tr>`
		: `<tr style="${covered}"><td>${i + 1}</td></tr>`,
	).join("");
}

const AVOID = "break-inside: avoid";
const WHOLE = ["1 S 2 3", "4 S 5 6", "7 S 8 9"];
const SPLIT = ["1 S 2 3 4 S 5", "6 7 S 8 9"];

test.describe("Breaks between rows a cell spans", () => {
	for (const { name, options, expected } of [
		{ name: "are avoided when every row avoids breaks", options: { first: AVOID, covered: AVOID }, expected: WHOLE },
		{ name: "are avoided when the row the cell starts in does", options: { first: AVOID }, expected: WHOLE },
		{ name: "are avoided when the cell does", options: { cell: AVOID }, expected: WHOLE },
		{ name: "are allowed when only the covered rows avoid breaks", options: { covered: AVOID }, expected: SPLIT },
		{ name: "are allowed by default", options: {}, expected: SPLIT },
		{ name: "are allowed when columns are to be avoided", options: { first: "break-inside: avoid-column" }, expected: SPLIT },
	]) {
		test(name, async ({ page }) => {
			expect((await paginate(page, groups(3, 3, options))).pages).toEqual(expected);
		});
	}

	test("are avoided in a table long enough to estimate its breaks", async ({ page }) => {
		const { pages } = await paginate(page, groups(8, 3), `tr { ${AVOID} }`);
		expect(pages).toEqual(Array.from({ length: 8 }, (_, i) => `${i * 3 + 1} S ${i * 3 + 2} ${i * 3 + 3}`));
	});

	test("are used by a group taller than the page", async ({ page }) => {
		const { pages } = await paginate(page, `<tr><td>0</td></tr>${groups(1, 8)}`, `tr { ${AVOID} }`);
		expect(pages).toEqual(["0", "1 S 2 3 4 5", "6 7 8"]);
	});

	test("are avoided inside a covered row as well", async ({ page }) => {
		const { pages } = await paginate(
			page,
			`<tr><td>1</td></tr><tr style="${AVOID}"><td>2</td><td rowspan="2">S</td></tr>
			<tr><td><p>a</p><p>b</p><p>c</p><p>d</p></td></tr>`,
		);
		expect(pages).toEqual(["1", "2 S abcd"]);
	});

	test("fall between rows when overlapping cells leave no better place", async ({ page }) => {
		const rows = Array.from({ length: 9 }, (_, i) => `<tr><td>${i + 1}</td><td rowspan="2">S</td></tr>`).join("");
		const { pages } = await paginate(page, rows, `tr { ${AVOID} }`);
		expect(pages).toEqual(["1 S 2 S 3 S 4 S 5 S", "6 S 7 S 8 S 9 S"]);
	});
});

test.describe("Row heights under a spanning cell", () => {
	test("leave out a cell its rows hold together", async ({ page }) => {
		const { sizes, pages } = await paginate(page, `${groups(1, 3, { lines: 3 })}<tr><td>4</td></tr><tr><td>5</td></tr>`);
		expect(sizes).toEqual([20, 20, 20, 20, 20]);
		expect(pages).toEqual(["1 S+1+2 2 3 4 5"]);
	});

	test("share what the cell needs beyond its rows", async ({ page }) => {
		const { sizes } = await paginate(page, groups(1, 2, { lines: 4 }));
		expect(sizes).toEqual([40, 40]);
	});

	test("include a cell whose span ends with its own row", async ({ page }) => {
		const { sizes } = await paginate(page, "<tr><td>1</td><td rowspan='3'><p>S</p><p>+1</p></td></tr>");
		expect(sizes).toEqual([40]);
	});
});
