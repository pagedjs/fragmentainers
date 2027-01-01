import { test, expect } from "../browser-fixture.js";

test.describe("layoutMulticolContainer", () => {
	test("dispatches multicol nodes to the multicol algorithm", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getLayoutAlgorithm } = await import("/src/layout/layout-driver.js");
			const { MulticolAlgorithm } = await import("/src/algorithms/multicol-container.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = '<div style="column-count:2;column-gap:0;margin:0;padding:0"></div>';
			document.body.appendChild(container);

			const node = new ElementLayoutNode(container.firstElementChild);
			const algoName = getLayoutAlgorithm(node).name;

			container.remove();
			return { algoName, expectedName: MulticolAlgorithm.name };
		});

		expect(result.algoName).toBe(result.expectedName);
	});

	test("does not dispatch non-multicol nodes to multicol", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getLayoutAlgorithm } = await import("/src/layout/layout-driver.js");
			const { MulticolAlgorithm } = await import("/src/algorithms/multicol-container.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = '<div style="margin:0;padding:0"></div>';
			document.body.appendChild(container);

			const node = new ElementLayoutNode(container.firstElementChild);
			const algoName = getLayoutAlgorithm(node).name;

			container.remove();
			return { algoName, multicolName: MulticolAlgorithm.name };
		});

		expect(result.algoName).not.toBe(result.multicolName);
	});

	test("lays out content across 2 columns", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="column-count:2;column-gap:0;margin:0;padding:0">
        <div style="height:100px;margin:0;padding:0"></div>
        <div style="height:100px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 100,
				fragmentainerBlockSize: 100,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "none",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			const out = {
				columnCount: result.fragment.childFragments.length,
				multicolColumnCount: result.fragment.multicolData.columnCount,
				multicolColumnWidth: result.fragment.multicolData.columnWidth,
			};

			container.remove();
			return out;
		});

		expect(result.columnCount).toBe(2);
		expect(result.multicolColumnCount).toBe(2);
		expect(result.multicolColumnWidth).toBe(300);
	});

	test("all content fits in one column when column height is large", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="column-count:2;column-gap:0;column-fill:auto;margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
        <div style="height:50px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 200,
				fragmentainerBlockSize: 200,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "none",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			container.remove();
			return { columnCount: result.fragment.childFragments.length };
		});

		expect(result.columnCount).toBe(1);
	});

	test("content flows across 3 columns", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="column-count:3;column-gap:0;margin:0;padding:0">
        <div style="height:100px;margin:0;padding:0"></div>
        <div style="height:100px;margin:0;padding:0"></div>
        <div style="height:100px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 100,
				fragmentainerBlockSize: 100,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "none",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			container.remove();
			return { columnCount: result.fragment.childFragments.length };
		});

		expect(result.columnCount).toBe(3);
	});

	test("respects column-fill: auto - stops at column count", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="column-count:2;column-gap:0;column-fill:auto;margin:0;padding:0">
        <div style="height:100px;margin:0;padding:0"></div>
        <div style="height:100px;margin:0;padding:0"></div>
        <div style="height:100px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 100,
				fragmentainerBlockSize: 100,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "none",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			const out = {
				columnCount: result.fragment.childFragments.length,
				breakToken: result.breakToken,
			};

			container.remove();
			return out;
		});

		expect(result.columnCount).toBe(2);
		expect(result.breakToken).toBe(null);
	});

	test("column-fill: balance also caps at column count and breaks overflow", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			// Default column-fill is balance: 3 columns' worth of content but only
			// 2 columns of 100px — the third must overflow to the next fragmentainer.
			container.innerHTML = `<div style="column-count:2;column-gap:0;margin:0;padding:0">
        <div style="height:100px;margin:0;padding:0"></div>
        <div style="height:100px;margin:0;padding:0"></div>
        <div style="height:100px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 100,
				fragmentainerBlockSize: 100,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "page",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			const out = {
				columnCount: result.fragment.childFragments.length,
				hasBreakToken: result.breakToken !== null,
			};
			container.remove();
			return out;
		});

		expect(result.columnCount).toBe(2);
		expect(result.hasBreakToken).toBe(true);
	});

	test("continues overflow columns onto the next fragmentainer (no content loss)", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const cell = '<div style="height:100px;margin:0;padding:0"></div>';
			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			// Six 100px children in 2 columns of 200px: four fit on page 1
			// (2 columns × 2 children), the remaining two continue on page 2.
			container.innerHTML = `<div style="column-count:2;column-gap:0;margin:0;padding:0">${cell.repeat(6)}</div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockOffsetInFragmentainer: 0,
					blockFragmentationType: "page",
				}),
			);

			const out = {
				pageCount: pages.length,
				colCounts: pages.map((p) => p.childFragments.length),
			};
			container.remove();
			return out;
		});

		// 2 columns on page 1, the overflow balanced on page 2 — all six children placed.
		expect(result.pageCount).toBe(2);
		expect(result.colCounts).toEqual([2, 2]);
	});

	test("sizes a short multicol to its tallest column, not the full height", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			// 60px of content in a column box with 200px available — the multicol
			// should occupy 60px, not consume the whole 200px.
			container.innerHTML = `<div style="column-count:2;column-gap:0;column-fill:auto;margin:0;padding:0">
        <div style="height:30px;margin:0;padding:0"></div>
        <div style="height:30px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 200,
				fragmentainerBlockSize: 200,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "none",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			const out = { blockSize: result.fragment.blockSize };
			container.remove();
			return out;
		});

		expect(result.blockSize).toBe(60);
	});

	test("resolves column width correctly with gap", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:620px";
			container.innerHTML = `<div style="column-count:2;column-gap:20px;margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 620,
				availableBlockSize: 200,
				fragmentainerBlockSize: 200,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "none",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			const out = {
				columnWidth: result.fragment.multicolData.columnWidth,
				columnGap: result.fragment.multicolData.columnGap,
			};

			container.remove();
			return out;
		});

		expect(result.columnWidth).toBe(300);
		expect(result.columnGap).toBe(20);
	});

	test("sets multicolData on the fragment", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:640px";
			container.innerHTML = `<div style="column-count:3;column-gap:10px;margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 640,
				availableBlockSize: 200,
				fragmentainerBlockSize: 200,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "none",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			const out = {
				hasMulticolData: !!result.fragment.multicolData,
				columnCount: result.fragment.multicolData.columnCount,
				columnGap: result.fragment.multicolData.columnGap,
			};

			container.remove();
			return out;
		});

		expect(result.hasMulticolData).toBe(true);
		expect(result.columnCount).toBe(3);
		expect(result.columnGap).toBe(10);
	});

	test("break-before: column forces a column break", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="column-count:3;column-gap:0;margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
        <div style="height:50px;break-before:column;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 200,
				fragmentainerBlockSize: 200,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "none",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			container.remove();
			return { columnCount: result.fragment.childFragments.length };
		});

		expect(result.columnCount).toBe(2);
	});

	test("emits break token with kMulticolData when nested in outer context", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator } = await import("/src/layout/layout-driver.js");
			const { MulticolAlgorithm } = await import("/src/algorithms/multicol-container.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="column-count:2;column-gap:0;column-fill:auto;margin:0;padding:0">
        <div style="height:100px;margin:0;padding:0"></div>
        <div style="height:100px;margin:0;padding:0"></div>
        <div style="height:100px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 100,
				fragmentainerBlockSize: 100,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "page",
			});
			const result = runLayoutGenerator(new MulticolAlgorithm(root, cs, null));

			const out = {
				hasBreakToken: !!result.breakToken,
				algorithmDataType: result.breakToken?.algorithmData?.type ?? null,
				columnCount: result.breakToken?.algorithmData?.columnCount ?? null,
				columnWidth: result.breakToken?.algorithmData?.columnWidth ?? null,
			};

			container.remove();
			return out;
		});

		expect(result.hasBreakToken).toBe(true);
		expect(result.algorithmDataType).toBe("MulticolData");
		expect(result.columnCount).toBe(2);
		expect(result.columnWidth).toBe(300);
	});

	test("does not infinitely recurse (column flow pattern)", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="column-count:2;column-gap:0;column-fill:auto;margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 200,
				fragmentainerBlockSize: 200,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "none",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			const out = {
				hasFragment: !!result.fragment,
				columnCount: result.fragment.childFragments.length,
			};

			container.remove();
			return out;
		});

		expect(result.hasFragment).toBe(true);
		expect(result.columnCount).toBe(1);
	});

	test("fragment inlineSize matches container", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:800px";
			container.innerHTML = `<div style="column-count:2;column-gap:0;margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 800,
				availableBlockSize: 200,
				fragmentainerBlockSize: 200,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "none",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			container.remove();
			return { inlineSize: result.fragment.inlineSize };
		});

		expect(result.inlineSize).toBe(800);
	});
});

async function paginateColumns(page, css, html) {
	return page.evaluate(
		async ({ css, html }) => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`p, h2 { margin: 0; font: 14px/20px monospace; } ${css}`);
			const source = document.createElement("template");
			source.innerHTML = html;
			const flow = new Fragmenter(source.content, { width: 300, height: 110, styles: [sheet] });
			const pages = [];
			for (const el of flow) {
				document.body.append(el);
				pages.push(el);
				if (pages.length > 20) break;
			}
			const text = pages.map((el) => el.textContent).join("");
			const range = document.createRange();
			const boxes = pages.flatMap((el) => [el, ...el.querySelectorAll("[data-column-block-size]")]);
			const clipped = boxes.flatMap((box) => {
				const edge = box.getBoundingClientRect();
				return [...box.querySelectorAll("p")].filter((p) => {
					range.selectNodeContents(p);
					const { right, bottom } = range.getBoundingClientRect();
					return right > edge.right || bottom > edge.bottom;
				});
			});
			const multicols = pages.flatMap((el) => [...el.querySelectorAll("[data-multicol-block-size]")]);
			const heights = multicols.map((el) => el.offsetHeight);
			flow.destroy();
			return { words: text.match(/\d{3}/g).map(Number), clipped: clipped.length, heights };
		},
		{ css, html },
	);
}

const numbers = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);
const paragraph = (from, to) => `<p>${numbers(from, to).join(" ")}</p>`;

test("places every line of text once, inside its column", async ({ page }) => {
	const result = await paginateColumns(
		page,
		".cols { columns: 2; margin: 10px 0; padding: 5px 20px; } h2 { column-span: all; }",
		`<div class="cols">${paragraph(100, 180)}<h2>180</h2>${paragraph(181, 300)}</div>`,
	);
	expect(result.words).toEqual(numbers(100, 300));
	expect(result.clipped).toBe(0);
});

test("breaks multicol containers nested in columns", async ({ page }) => {
	const cols = (content) => `<div class="cols">${content}</div>`;
	const result = await paginateColumns(
		page,
		".cols { columns: 2; column-gap: 10px; }",
		cols(paragraph(100, 130) + cols(paragraph(130, 160) + cols(paragraph(160, 200)))),
	);
	expect(result.words).toEqual(numbers(100, 200));
	expect(result.clipped).toBe(0);
});

test("balances the columns of the last fragment only", async ({ page }) => {
	const css = ".cols { columns: 2; column-gap: 0; }";
	const html = `<div class="cols">${paragraph(100, 200)}</div>`;
	const balanced = await paginateColumns(page, css, html);
	expect(balanced.heights).toEqual([110, 110, 60]);
	const filled = await paginateColumns(page, `${css} .cols { column-fill: auto; }`, html);
	expect(filled.heights).toEqual([110, 110, 100]);
});

test("ends at height or max-height and continues its text on the next page", async ({ page }) => {
	const css = (limit) => `.cols { columns: 2; column-gap: 0; ${limit}: 125px; }`;
	const html = (to) => `<div class="cols">${paragraph(100, to)}</div><p>999</p>`;
	for (const limit of ["height", "max-height"]) {
		const { words, clipped, heights } = await paginateColumns(page, css(limit), html(200));
		expect(heights).toEqual([110, 15, 0, 0]);
		expect(clipped).toBe(0);
		expect(words.at(-1)).toBe(199);
		expect(words.filter((word) => word !== 999)).toEqual(numbers(100, 200));
	}
	const nested = `<div class="cols"><div style="columns: 2">${paragraph(100, 200)}</div></div>`;
	expect((await paginateColumns(page, css("height"), nested)).clipped).toBe(0);
	const short = await paginateColumns(page, css("height"), html(102));
	expect(short.heights).toEqual([110, 15]);
});

test("moves a whole spanner that avoids breaks below the columns", async ({ page }) => {
	const { heights } = await paginateColumns(
		page,
		".cols { columns: 2; } h2 { column-span: all; break-inside: avoid; }",
		'<div class="cols"><p>100<br>101<br>102<br>103</p><h2>104<br>105<br>106<br>107</h2></div>',
	);
	expect(heights).toEqual([110, 80]);
});

const FLOAT_CSS = ".cols { columns: 2; } h2 { column-span: all; } .float { float: left; width: 60px; orphans: 1; widows: 1; }";
const float = (from, to) => `<p class="float">${numbers(from, to).join("<br>")}</p>`;

test("continues a float at the top of the next column", async ({ page }) => {
	const { clipped, heights } = await paginateColumns(
		page, FLOAT_CSS, `<p>100</p><div class="cols">${float(101, 106)}</div>`,
	);
	expect(heights).toEqual([60]);
	expect(clipped).toBe(0);
});

test("puts a spanner below all of a float", async ({ page }) => {
	const split = await paginateColumns(page, FLOAT_CSS, `<div class="cols"><p>100</p>${float(101, 106)}<h2>106</h2></div>`);
	expect(split).toEqual({ words: numbers(100, 107), clipped: 0, heights: [80] });
	const image = '<img class="float" style="height: 70px">';
	const moved = await paginateColumns(
		page, FLOAT_CSS, `<p>100<br>101<br>102</p><div class="cols">${image}<h2>${numbers(103, 117).join(" ")}</h2></div>`,
	);
	expect(moved).toEqual({ words: numbers(100, 117), clipped: 0, heights: [110] });
});

test("shows an absolutely positioned box that is taller than its row", async ({ page }) => {
	const isShown = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
		const source = document.createElement("template");
		source.innerHTML = `<style>h2 { column-span: all; }</style><div style="columns: 2">
			<p style="position: relative">text<b style="position: absolute; top: 0; height: 200px; overflow: hidden">b</b></p>
			<h2>title</h2></div>`;
		const flow = new Fragmenter(source.content, { width: 300, height: 400 });
		const [fragment] = flow;
		document.body.append(fragment);
		const box = fragment.querySelector("b");
		const { left, bottom } = box.getBoundingClientRect();
		const isShown = box.getRootNode().elementFromPoint(left + 1, bottom - 1) === box;
		flow.destroy();
		return isShown;
	});
	expect(isShown).toBe(true);
});

test("measures a spanner at the width it has across the columns", async ({ page }) => {
	const html = `<div class="cols"><h2>${numbers(100, 114).join(" ")}</h2></div>`;
	for (const width of ["width: fit-content", "width: 0; min-width: 90%"]) {
		const { heights } = await paginateColumns(page, `.cols { columns: 2; } h2 { column-span: all; ${width}; }`, html);
		expect(heights, width).toEqual([40]);
	}
});

test("lays out a spanner between balanced rows of columns", async ({ page }) => {
	const place = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
		const css = `
			p, h2 { margin: 0; font: 14px/20px monospace; }
			.cols { columns: 2; gap: 10px; }
			b { position: absolute; }
			h2 { column-span: all; margin: 10px 0; width: 60%; }`;
		const lines = (count) => Array(count).fill("line").join("<br>");
		const html = `<div class="cols"><b>1</b><h2>a heading</h2><p>${lines(6)}</p><h2>a heading as wide as two lines</h2><p>${lines(8)}</p></div>`;
		const read = (root) => {
			const { left, top } = root.getBoundingClientRect();
			const range = document.createRange();
			const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
			const places = [];
			while (walker.nextNode()) {
				range.selectNodeContents(walker.currentNode);
				for (const rect of range.getClientRects()) places.push([rect.left - left, rect.top - top].map(Math.round));
			}
			return places;
		};
		const native = document.createElement("div");
		native.style.width = "300px";
		native.innerHTML = `<style>${css}</style>${html}`;
		document.body.append(native);
		const expected = read(native.querySelector(".cols"));

		const sheet = new CSSStyleSheet();
		sheet.replaceSync(css);
		const source = document.createElement("template");
		source.innerHTML = html;
		const flow = new Fragmenter(source.content, { width: 300, height: 400, styles: [sheet] });
		const [fragment] = flow;
		document.body.append(fragment);
		const actual = read(fragment.querySelector(".cols"));
		flow.destroy();
		return { expected, actual };
	});
	expect(place.expected).toHaveLength(18);
	expect(place.actual).toEqual(place.expected);
});

test("an early break between columns leaves the box as tall as its columns", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const template = document.createElement("template");
		template.innerHTML = `<style>
			div { break-inside: avoid; columns: 2; column-fill: auto; column-gap: 0; }
			h2, p { margin: 0; font: 16px/20px sans-serif; }
			h2 { break-after: avoid; }
		</style><div><p>1</p><p>2</p><p>3</p><h2>4</h2><p>5<br>6</p></div><p>7</p>`;
		const flow = new Fragmenter(template.content, { width: 300, height: 90 });
		const pages = [...flow];
		document.body.append(...pages);
		const heading = pages[0].querySelector("h2").getBoundingClientRect().left - pages[0].getBoundingClientRect().left;
		const text = pages.map((element) => element.textContent);
		for (const element of pages) element.remove();
		flow.destroy();
		return { text, heading };
	});
	expect(result).toEqual({ text: ["123456", "7"], heading: 150 });
});

test("starts each spanning chapter title on the page it asks for", async ({ page }) => {
	const titles = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			@page { size: 300px; margin: 0; }
			body { margin: 0; columns: 2; }
			h2, p { margin: 0; font: 14px/20px monospace; }
			h2 { column-span: all; break-before: right; }`);
		const source = document.createElement("template");
		source.innerHTML = "<h2>title</h2><p>text</p>".repeat(3);
		const flow = new Fragmenter(source.content, { styles: [sheet] });
		const pages = [...flow];
		document.body.append(...pages);
		const titles = pages.map((el) => {
			const title = el.querySelector("h2");
			return title && [title.offsetWidth, el.querySelector("p").offsetTop - title.offsetTop];
		});
		flow.destroy();
		return titles;
	});
	expect(titles).toEqual([[300, 20], null, [300, 20], null, [300, 20]]);
});
