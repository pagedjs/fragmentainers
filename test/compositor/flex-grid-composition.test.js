import { test, expect } from "../browser-fixture.js";

// Eight 20px lines: breaks inside the item on a 100px fragmentainer.
const LINES = Array(8).fill("line").join("<br>");
// Six 20px lines: three fit under a 20px row and a 10px gap.
const SIX_LINES = Array(6).fill("line").join("<br>");

function composeBox(page, html) {
	return page.evaluate(async (content) => {
		const { Fragmenter } = await import("/src/index.js");

		const template = document.createElement("template");
		template.innerHTML = content;
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			.box > div { margin: 0; font: 10px/20px monospace; }
			.short { height: 40px; }
		`);

		const flow = new Fragmenter(template.content, { width: 300, height: 100, styles: [sheet] });
		const out = [];
		for (const el of flow) {
			document.body.appendChild(el);
			const box = el.querySelector(".box");
			out.push({
				nested: box.querySelectorAll(".box").length,
				children: [...box.children].map(
					(child) => child.className + (child.hasAttribute("data-past-block-end") ? ":done" : ""),
				),
			});
		}
		flow.destroy();
		return out;
	}, html);
}

// Border-box offsets relative to each item's fragment container.
function itemOffsets(page, html) {
	return page.evaluate(async (content) => {
		const { Fragmenter } = await import("/src/index.js");

		const template = document.createElement("template");
		template.innerHTML = content;
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(".i { margin: 0; font: 10px/20px monospace; }");

		const flow = new Fragmenter(template.content, { width: 300, height: 100, styles: [sheet] });
		const out = [];
		for (const el of flow) {
			document.body.appendChild(el);
			const origin = el.getBoundingClientRect();
			out.push(
				[...el.querySelectorAll(".i")].map((item) => {
					const rect = item.getBoundingClientRect();
					return {
						id: item.dataset.fragId || item.id,
						top: Math.round(rect.top - origin.top),
						left: Math.round(rect.left - origin.left),
						done: item.hasAttribute("data-past-block-end"),
					};
				}),
			);
		}
		flow.destroy();
		return out;
	}, html);
}

test.describe("Flex line and grid row composition", () => {
	test("flex items are children of one container clone", async ({ page }) => {
		const result = await composeBox(
			page,
			`<div class="box" style="display:flex;flex-wrap:wrap">
				<div class="tall" style="width:150px">${LINES}</div>
				<div class="short" style="width:150px"></div>
				<div class="short" style="width:300px"></div>
			</div>`,
		);

		expect(result).toEqual([
			{ nested: 0, children: ["tall", "short"] },
			{ nested: 0, children: ["tall", "short:done", "short"] },
		]);
	});

	test("grid items are children of one container clone", async ({ page }) => {
		const result = await composeBox(
			page,
			`<div class="box" style="display:grid;grid-template-columns:1fr 1fr">
				<div class="tall" style="grid-row-start:1">${LINES}</div>
				<div class="short" style="grid-row-start:1"></div>
				<div class="short" style="grid-row-start:2"></div>
			</div>`,
		);

		expect(result).toEqual([
			{ nested: 0, children: ["tall", "short"] },
			{ nested: 0, children: ["tall", "short:done", "short"] },
		]);
	});

	test("grid continuation drops the gutters of rows left behind", async ({ page }) => {
		const result = await itemOffsets(
			page,
			`<div class="box" style="display:grid;row-gap:50px">
				<div class="i" id="a" style="height:60px;grid-row-start:1"></div>
				<div class="i" id="b" style="height:60px;grid-row-start:2;grid-row-end:3"></div>
				<div class="i" id="c" style="height:20px;grid-row-start:3"></div>
			</div>`,
		);

		expect(result.map((items) => items.map(({ id, top }) => ({ id, top })))).toEqual([
			[{ id: "a", top: 0 }],
			[{ id: "b", top: 0 }],
			[{ id: "c", top: 0 }],
		]);
	});

	test("resumed grid row keeps its completed item and the next row one gap below", async ({
		page,
	}) => {
		const result = await itemOffsets(
			page,
			`<div class="box" style="display:grid;grid-template-columns:1fr 1fr;row-gap:10px">
				<div class="i" id="lead" style="height:20px;grid-row-start:1;grid-column:1 / 3"></div>
				<div class="i" id="tall" style="grid-row-start:2;grid-column-start:1">${SIX_LINES}</div>
				<div class="i" id="short" style="height:40px;grid-row-start:2;grid-column-start:2"></div>
				<div class="i" id="next" style="height:20px;grid-row-start:3;grid-column-start:1"></div>
			</div>`,
		);

		// Page 1: the lead row, a 10px gap, then three of the tall item's lines.
		expect(result).toHaveLength(2);
		const [tall, short, next] = result[1];
		expect(tall).toMatchObject({ id: "tall~2", top: 0, left: 0, done: false });
		expect(short).toMatchObject({ id: "short~2", top: 0, left: 150, done: true });
		// The tall item's last three lines resume the row; the next row sits one gap below.
		expect(next).toMatchObject({ id: "next", top: 70, left: 0, done: false });
	});

	test("a broken row container does not repeat its minimum height", async ({ page }) => {
		const result = await itemOffsets(
			page,
			`<div style="display:flex;min-height:140px"><div class="i" id="a">${LINES}</div></div>
			<div class="i" id="b" style="height:20px"></div>`,
		);

		expect(result[1]).toEqual([
			{ id: "a~2", top: 0, left: 0, done: false },
			{ id: "b", top: 60, left: 0, done: false },
		]);
	});

	test("a fixed-height row container finishes its box while overflowing items continue", async ({
		page,
	}) => {
		const result = await itemOffsets(
			page,
			`<div style="display:flex;height:50px"><div class="i" id="a">${LINES}</div></div>
			<div class="i" id="b" style="height:20px"></div>`,
		);

		expect(result).toEqual([
			[
				{ id: "a", top: 0, left: 0, done: false },
				{ id: "b", top: 50, left: 0, done: false },
			],
			[{ id: "a~2", top: 0, left: 0, done: false }],
		]);
	});

	test("a column container breaks between items to keep one whole", async ({ page }) => {
		const result = await itemOffsets(
			page,
			`<div style="display:flex;flex-direction:column;row-gap:10px">
				<div class="i" id="a" style="height:60px"></div>
				<div class="i" id="b" style="break-inside:avoid">one<br>two<br>three</div>
			</div>`,
		);

		expect(result.map((items) => items.map(({ id, top }) => [id, top]))).toEqual([[["a", 0]], [["b", 0]]]);
	});

	test("a wrapping column container is kept whole", async ({ page }) => {
		const item = (id) => `<div class="i" id="${id}" style="width:50%;height:40px"></div>`;
		const result = await itemOffsets(
			page,
			`<div class="i" id="a" style="height:40px"></div>
			<div style="display:flex;flex-flow:column wrap;height:60px">${item("b")}${item("c")}</div>
			<div class="i" id="d" style="height:20px"></div>`,
		);

		expect(result.map((items) => items.map(({ id, top, left }) => [id, top, left]))).toEqual([
			[["a", 0, 0], ["b", 40, 0], ["c", 40, 150]],
			[["d", 0, 0]],
		]);
	});

	test("a grid container ends at its height, counting the pages it fills", async ({ page }) => {
		const items = Array.from(
			{ length: 10 },
			(_, i) => `<div class="i" id="r${i}" style="height:40px;break-inside:avoid"></div>`,
		).join("");
		const pagesOf = async (style) => {
			const pages = await itemOffsets(
				page,
				`<div style="display:grid;grid-template-columns:1fr 1fr;${style}">${items}</div>
				<div class="i" id="next" style="height:20px"></div>`,
			);
			return pages.map((shown) => shown.map(({ id, top }) => `${id} ${top}`));
		};
		const first = ["r0 0", "r1 0", "r2 40", "r3 40"];
		const second = ["r4 0", "r5 0", "r6 40", "r7 40", "next 50"];

		expect(await pagesOf("height:150px")).toEqual([first, second, ["r8 0", "r9 0"]]);
		expect(await pagesOf("max-height:150px;overflow:hidden")).toEqual([first, second]);
		// The rest of the rows is taller than the rest of the minimum.
		expect((await pagesOf("min-height:150px"))[1].at(-1)).toBe("r7 40");
	});

	test("column flex item resumes where it broke", async ({ page }) => {
		const result = await page.evaluate(async (lines) => {
			const { Fragmenter } = await import("/src/index.js");

			const template = document.createElement("template");
			template.innerHTML = `<div style="display:flex;flex-direction:column">
				<div id="tall" style="flex:none;font:10px/20px monospace">${lines}</div>
				<div id="next" style="flex:none;height:20px"></div>
			</div>`;

			const flow = new Fragmenter(template.content, { width: 300, height: 100 });
			const out = [];
			for (const el of flow) {
				document.body.appendChild(el);
				const origin = el.getBoundingClientRect();
				out.push(
					[...el.querySelectorAll("[id]")].map((item) => {
						const rect = item.getBoundingClientRect();
						return {
							id: item.dataset.fragId || item.id,
							top: Math.round(rect.top - origin.top),
							height: Math.round(rect.height),
							resumed: item.hasAttribute("data-split-from"),
						};
					}),
				);
			}
			flow.destroy();
			return out;
		}, LINES);

		// Five of the eight lines fit the first fragmentainer; three resume.
		expect(result).toEqual([
			[{ id: "tall", top: 0, height: 100, resumed: false }],
			[
				{ id: "tall~2", top: 0, height: 60, resumed: true },
				{ id: "next", top: 60, height: 20, resumed: false },
			],
		]);
	});
});
