import { test, expect } from "../browser-fixture.js";

// Pages of ten 20px lines.
const layout = (page, html) =>
	page.evaluate(async (html) => {
		const { Fragmenter, PageResolver } = await import("/src/index.js");
		const template = document.createElement("template");
		template.innerHTML = html;
		const styles = new CSSStyleSheet();
		styles.replaceSync(`
			@page { size: 200px 200px; margin: 0 }
			body { margin: 0 }
			p { margin: 0; font: 16px/20px monospace; orphans: 1; widows: 1 }
			.float { float: left; width: 60px }
		`);
		const flow = new Fragmenter(template.content, {
			resolver: PageResolver.fromStyleSheets([styles]),
			styles: [styles],
		});
		const pages = [];
		for (const el of flow) {
			el.style.cssText = "display: block; width: 200px";
			document.body.append(el);
			const { top } = el.getBoundingClientRect();
			const range = document.createRange();
			const box = el.querySelector("[data-block-slice]") ?? el.querySelector(".float");
			const words = [...el.querySelectorAll("p")].flatMap((p) => p.textContent.match(/\w+/g) ?? []);
			const lines = new Set();
			for (const p of el.querySelectorAll("p")) {
				range.selectNodeContents(p);
				for (const rect of range.getClientRects()) if (rect.width > 1) lines.add(Math.round((rect.top - top) / 20));
			}
			const rect = box?.getBoundingClientRect();
			pages.push({ float: rect ? [rect.top - top, rect.bottom - top] : null, words: words.length, lines: lines.size });
			el.remove();
		}
		flow.destroy();
		return pages;
	}, html);

const words = (count) => Array.from({ length: count }, () => "wwwwwwwwwwwwww").join(" ");

test("text fills the page beside a float split across a break", async ({ page }) => {
	const pages = await layout(page, `<div class="float" style="height: 300px"></div><p>${words(25)}</p>`);
	expect(pages).toEqual([
		{ float: [0, 200], words: 10, lines: 10 },
		{ float: [0, 100], words: 10, lines: 10 },
		{ float: null, words: 5, lines: 5 },
	]);
});

test("a page is laid out again without a float that moves to the next one", async ({ page }) => {
	const short = Array.from({ length: 40 }, () => "wwwwwwww").join(" ");
	const pages = await layout(
		page,
		`<p>${words(8)}</p><div class="float" style="height: 100px; break-inside: avoid"></div><p>${short}</p>`,
	);
	// Two words to a line without the float, one beside it.
	expect(pages[0]).toEqual({ float: null, words: 12, lines: 10 });
	expect(pages[1]).toEqual({ float: [0, 100], words: 15, lines: 10 });
});

test("a table too wide for the space beside a float continues below it", async ({ page }) => {
	const pages = await layout(
		page,
		`<p>${words(8)}</p>
		<div class="float" style="height: 100px; break-inside: avoid"></div>
		<table style="width: 180px; border-collapse: collapse"><tr><td style="padding: 0"><p>${words(12)}</p></td></tr></table>`,
	);
	expect(pages).toEqual([
		{ float: null, words: 10, lines: 10 },
		{ float: [0, 100], words: 5, lines: 5 },
		{ float: null, words: 5, lines: 5 },
	]);
});

test("text takes the full width once floats that end out of order are done", async ({ page }) => {
	const pages = await layout(
		page,
		`<div class="float" style="width: 40px; height: 500px"></div>
		<div style="float: right; width: 40px; height: 250px"></div>
		<p>${Array.from({ length: 60 }, () => "wwwwwwww").join(" ")}</p>`,
	);
	expect(pages[3]).toEqual({ float: null, words: 20, lines: 10 });
});

test("a box that clears a float moved to the next page follows it", async ({ page }) => {
	const pages = await layout(
		page,
		`<p>${words(5)}</p>
		<div class="float" style="height: 180px; break-inside: avoid"></div>
		<p style="clear: both">${words(3)}</p>`,
	);
	expect(pages.map(({ float, words }) => [float, words])).toEqual([[null, 5], [[0, 180], 1], [null, 2]]);
});

test("forced breaks on both sides of a float are both taken", async ({ page }) => {
	const before = '<p>a</p><div class="float" style="height: 40px; break-before: page"></div>';
	const after = '<p style="break-after: page">a</p><div class="float" style="height: 40px"></div>';
	for (const start of [before, after]) {
		const pages = await layout(page, `<section>${start}<p style="break-before: page">b</p></section>`);
		expect(pages.map(({ float, words }) => [float, words])).toEqual([[null, 1], [[0, 40], 0], [null, 1]]);
	}
});

test("a float's break-after is taken once, on the page where the float starts", async ({ page }) => {
	const cases = [
		["height: 40px", [[[20, 60], 1], [null, 1]]],
		["height: 300px", [[[20, 200], 1], [[0, 120], 1]]],
		["height: 190px; break-inside: avoid", [[null, 1], [[0, 190], 0], [null, 1]]],
	];
	for (const [style, expected] of cases) {
		const flow = `<p>a</p><div class="float" style="${style}; break-after: page"></div><p>b</p>`;
		for (const html of [flow, `<section>${flow}</section>`]) {
			const pages = await layout(page, html);
			expect(pages.map(({ float, words }) => [float, words])).toEqual(expected);
		}
	}
});

test("a float's break-after leaves no heading behind and makes no page for an absolute box", async ({ page }) => {
	const float = '<div class="float" style="height: 40px; break-after: page"></div>';
	const heading = '<p style="break-after: avoid">h</p>';
	const pushed = await layout(page, `<section>${"<p>a</p>".repeat(9)}${heading}${float}<p>b</p></section>`);
	expect(pushed.map(({ float, words }) => [float, words])).toEqual([[null, 9], [[20, 60], 1], [null, 1]]);
	const last = await layout(page, `<section><p>a</p>${float}<div style="position: absolute">b</div></section>`);
	expect(last).toHaveLength(1);
});

test("a float after a named page stays on it, whatever its own page name", async ({ page }) => {
	for (const name of ["auto", "b"]) {
		const flow = `<p style="page: a">a</p><div class="float" style="height: 40px; page: ${name}"></div><p style="page: c">c</p>`;
		for (const html of [flow, `<section>${flow}</section>`]) {
			const pages = await layout(page, html);
			expect(pages.map(({ float, words }) => [float, words])).toEqual([[[20, 60], 1], [null, 1]]);
		}
	}
});

test("a float that does not fit a table cell starts the next page", async ({ page }) => {
	const pages = await layout(page, `<table style="border-spacing: 0"><tr><td style="padding: 0">
		${"<p>a</p>".repeat(10)}<div class="float" style="height: 40px"></div>
	</td></tr></table>`);
	expect(pages.map(({ float, words }) => [float, words])).toEqual([[null, 10], [[0, 40], 0]]);
});

test("a page name breaks once beside a float that goes on past the break", async ({ page }) => {
	const pages = await layout(
		page,
		'<section><div class="float" style="height: 500px"></div><p style="page: a">a</p><p style="page: c">c</p></section>',
	);
	expect(pages.map(({ words }) => words)).toEqual([1, 1, 0]);
});

test("text beside a resumed float stays aligned when body already has content", async ({ page }) => {
	await page.evaluate(() => {
		const banner = document.createElement("div");
		banner.style.height = "150px";
		document.body.prepend(banner);
	});
	const pages = await layout(page, `<div class="float" style="height: 300px"></div><p>${words(25)}</p>`);
	expect(pages).toEqual([
		{ float: [0, 200], words: 10, lines: 10 },
		{ float: [0, 100], words: 10, lines: 10 },
		{ float: null, words: 5, lines: 5 },
	]);
});

test("a box whose padding leaves no room for its first child resumes below the padding", async ({ page }) => {
	const float = '<div class="float" style="width: 100%; height: 150px; break-inside: avoid"></div>';
	const pages = await layout(page, `<div style="padding-top: 190px">${float}<p>${words(5)}</p></div>`);
	expect(pages.map(({ float, words }) => [float, words])).toEqual([[null, 0], [[0, 150], 2], [null, 3]]);
});

test("a float that starts an item of a moved grid row is placed on the page", async ({ page }) => {
	const pages = await layout(
		page,
		`<div style="display: grid">
			<p>${words(8)}</p>
			<div style="break-inside: avoid"><div class="float" style="height: 60px"></div><p>${words(4)}</p></div>
		</div>`,
	);
	expect(pages).toEqual([
		{ float: null, words: 8, lines: 8 },
		{ float: [0, 60], words: 4, lines: 4 },
	]);
});

test("a BFC root keeps its bottom padding below a taller float", async ({ page }) => {
	const blockSize = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const template = document.createElement("template");
		template.innerHTML = "<div style=\"display: flow-root; padding-bottom: 20px\"><div style=\"float: left; width: 60px; height: 100px\"></div></div>";
		const flow = new Fragmenter(template.content, { width: 200, height: 200 });
		[...flow];
		const size = flow.fragments[0].childFragments[0].blockSize;
		flow.destroy();
		return size;
	});
	expect(blockSize).toBe(120);
});

test("text after a table stays on the page of a float before it", async ({ page }) => {
	const text = (word) => `<p style="font: 16px serif; margin: 16px 0">${word}</p>`;
	const pages = await layout(
		page,
		`<div class="float" style="height: 30px"></div>intro
		<table style="border-spacing: 0"><tr><td style="padding: 0">row${text("row")}</td></tr></table>${text("after")}`,
	);
	expect(pages.map((entry) => entry.words)).toEqual([2]);
});

test("content after a formatting context root follows a float the root moves to the next page", async ({ page }) => {
	const float = '<div class="float" style="height: 100px; break-inside: avoid"></div>';
	for (const root of [
		`<div style="display: flow-root"><p>${words(8)}</p>${float}</div>`,
		`<div style="display: flex; flex-direction: column"><p>${words(8)}</p><section><p>${words(1)}</p>${float}</section></div>`,
	]) {
		const pages = await layout(page, `${root}<p>${words(1)}</p>`);
		expect(pages.map(({ float }) => float)).toEqual([null, [0, 100]]);
		expect(pages[1].words).toBe(1);
	}
});

test("an item of a column flex container contains its float", async ({ page }) => {
	const pages = await layout(
		page,
		`<div style="display: flex; flex-direction: column">
			<section><div class="float" style="height: 100px"></div><p>a</p></section>
			<p style="height: 120px; break-inside: avoid">b</p>
		</div>`,
	);
	expect(pages.map(({ float, words }) => [float, words])).toEqual([[[0, 100], 1], [null, 1]]);
});
