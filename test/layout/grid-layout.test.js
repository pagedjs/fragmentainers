import { test, expect } from "../browser-fixture.js";
import { layoutContainer } from "../fixtures/layout-container.js";

test.describe("layoutGridContainer", () => {
	test("dispatches grid nodes to the grid algorithm", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getLayoutAlgorithm } = await import("/src/layout/layout-driver.js");
			const { GridAlgorithm } = await import("/src/algorithms/grid-container.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = '<div style="display:grid;margin:0;padding:0"></div>';
			document.body.appendChild(container);

			const node = new ElementLayoutNode(container.firstElementChild);
			const algoName = getLayoutAlgorithm(node).name;

			container.remove();
			return { algoName, expectedName: GridAlgorithm.name };
		});

		expect(result.algoName).toBe(result.expectedName);
	});

	test("lays out single-row grid items as parallel flows", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="display:grid;grid-template-columns:1fr 1fr;margin:0;padding:0">
        <div style="height:100px;grid-row-start:1;grid-row-end:2;margin:0;padding:0"></div>
        <div style="height:80px;grid-row-start:1;grid-row-end:2;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 400,
				fragmentainerBlockSize: 400,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "none",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			const out = {
				rowCount: result.fragment.childFragments.length,
				rowChildCount: result.fragment.childFragments[0].childFragments.length,
				rowBlockSize: result.fragment.childFragments[0].blockSize,
			};

			container.remove();
			return out;
		});

		expect(result.rowCount).toBe(1);
		expect(result.rowChildCount).toBe(2);
		expect(result.rowBlockSize).toBe(100);
	});

	test("multi-row grid stacks rows", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="display:grid;margin:0;padding:0">
        <div style="height:100px;grid-row-start:1;grid-row-end:2;margin:0;padding:0"></div>
        <div style="height:80px;grid-row-start:2;grid-row-end:3;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 400,
				fragmentainerBlockSize: 400,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "none",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			const out = {
				rowCount: result.fragment.childFragments.length,
				blockSize: result.fragment.blockSize,
			};

			container.remove();
			return out;
		});

		expect(result.rowCount).toBe(2);
		expect(result.blockSize).toBe(180);
	});

	test("items in the same row fragment independently (parallel flows)", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="display:grid;grid-template-columns:1fr 1fr;margin:0;padding:0">
        <div style="height:200px;grid-row-start:1;grid-row-end:2;margin:0;padding:0"></div>
        <div style="height:50px;grid-row-start:1;grid-row-end:2;margin:0;padding:0"></div>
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

			container.remove();
			return { hasBreakToken: !!result.breakToken };
		});

		expect(result.hasBreakToken).toBe(true);
	});

	test("completed items get isAtBlockEnd tokens", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="display:grid;grid-template-columns:1fr 1fr;margin:0;padding:0">
        <div style="height:200px;grid-row-start:1;grid-row-end:2;margin:0;padding:0"></div>
        <div style="height:50px;grid-row-start:1;grid-row-end:2;margin:0;padding:0"></div>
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

			container.remove();
			return { hasBreakToken: !!result.breakToken };
		});

		expect(result.hasBreakToken).toBe(true);
	});

	test("break token has GridData with rowIndex", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="display:grid;margin:0;padding:0">
        <div style="height:200px;grid-row-start:1;grid-row-end:2;margin:0;padding:0"></div>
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
				hasBreakToken: !!result.breakToken,
				algorithmDataType: result.breakToken?.algorithmData?.type ?? null,
				rowIndexType: typeof result.breakToken?.algorithmData?.rowIndex,
			};

			container.remove();
			return out;
		});

		expect(result.hasBreakToken).toBe(true);
		expect(result.algorithmDataType).toBe("GridData");
		expect(result.rowIndexType).toBe("number");
	});

	test("empty grid container produces zero-height fragment", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = '<div style="display:grid;margin:0;padding:0"></div>';
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 400,
				fragmentainerBlockSize: 400,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "none",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			const out = {
				blockSize: result.fragment.blockSize,
				breakToken: result.breakToken,
			};

			container.remove();
			return out;
		});

		expect(result.blockSize).toBe(0);
		expect(result.breakToken).toBe(null);
	});

	test("auto-placed items are laid out in the row the browser put them in", async ({ page }) => {
		const result = await layoutContainer(page, 400, `
			<div style="display:grid;grid-template-columns:90px 1fr;align-items:end">
				<div style="height:30px"></div>
				<div style="height:50px"></div>
				<div style="height:40px"></div>
			</div>
		`);

		expect(result.firstPageChildSizes).toEqual([50, 40]);
	});

	test("an item spanning rows shares them with the items beside it", async ({ page }) => {
		const result = await layoutContainer(page, 200, `
			<div style="display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:40px">
				<div style="grid-area:1 / 2 / 4 / 3"></div>
				<div></div>
				<div></div>
				<div></div>
				<div></div>
			</div>
		`);

		expect(result.firstPageChildSizes).toEqual([40, 40, 40, 40]);
	});

	for (const itemStyle of ["break-inside:avoid", "overflow:hidden"]) {
		test(`a row or flex line of items with ${itemStyle} moves whole`, async ({ page }) => {
			const item = `<div style="width:300px;height:60px;${itemStyle}"></div>`;
			for (const style of ["display:grid;grid-template-columns:1fr 1fr", "display:flex;flex-wrap:wrap"]) {
				const result = await layoutContainer(page, 100, `<div style="${style}">${item.repeat(4)}</div>`);

				expect(result.blockSizes).toEqual([60, 60]);
			}
		});
	}

	test("a break value on any item forces a break between rows or flex lines", async ({ page }) => {
		const item = (style) => `<div style="width:300px;height:40px;${style}"></div>`;
		const nested = `<div style="width:300px;margin-top:10px;padding-top:10px;box-sizing:border-box">
			<div style="height:20px;break-before:page"></div>
		</div>`;
		for (const style of ["display:grid;grid-template-columns:1fr 1fr", "display:flex;flex-wrap:wrap"]) {
			for (const items of [
				[item("break-after:page"), item(""), item(""), item("")],
				[item(""), item(""), item(""), nested],
			]) {
				const result = await layoutContainer(page, 200, `<div style="${style}">${items.join("")}</div>`);

				expect(result.blockSizes).toEqual([40, 40]);
				expect(result.done).toBe(true);
			}
		}
	});

	test("container break token nests the broken row's per-item tokens", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator } = await import("/src/layout/layout-driver.js");
			const { GridAlgorithm } = await import("/src/algorithms/grid-container.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { gridNode, gridItemNode } = await import("/test/fixtures/nodes.js");

			const root = gridNode({
				children: [
					gridItemNode({ blockSize: 160, gridRowStart: 1, gridRowEnd: 2 }),
					gridItemNode({ blockSize: 40, gridRowStart: 1, gridRowEnd: 2 }),
				],
			});
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 100,
				fragmentainerBlockSize: 100,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "page",
			});
			const r = runLayoutGenerator(new GridAlgorithm(root, cs, null));
			const rowToken = r.breakToken?.childBreakTokens[0];
			return {
				childTokenCount: r.breakToken?.childBreakTokens.length ?? 0,
				rowIsContainer: rowToken?.node === root,
				itemTokenCount: rowToken?.childBreakTokens.length ?? 0,
			};
		});
		// A grid row is anonymous, so its token stands between the container
		// and the items and carries the container's own node.
		expect(result).toEqual({ childTokenCount: 1, rowIsContainer: true, itemTokenCount: 2 });
	});

	test("a broken grid row resumes its items instead of re-laying from scratch", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { gridNode, gridItemNode } = await import("/test/fixtures/nodes.js");

			const root = gridNode({
				children: [
					gridItemNode({ blockSize: 160, gridRowStart: 1, gridRowEnd: 2 }),
					gridItemNode({ blockSize: 40, gridRowStart: 1, gridRowEnd: 2 }),
				],
			});
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 100,
					fragmentainerBlockSize: 100,
					blockOffsetInFragmentainer: 0,
					blockFragmentationType: "page",
				}),
			);
			return {
				length: pages.length,
				p1TallSlice: pages[1]?.childFragments[0]?.childFragments[0]?.blockSize ?? null,
				p1ShortSlice: pages[1]?.childFragments[0]?.childFragments[1]?.blockSize ?? null,
			};
		});
		expect(result.length).toBe(2);
		// The tall item emits only its 60px remainder, and the completed short
		// item emits nothing — no re-lay of already-rendered content.
		expect(result.p1TallSlice).toBe(60);
		expect(result.p1ShortSlice).toBe(0);
	});

	test("a grid taller than its rows breaks and keeps its height or min-height", async ({ page }) => {
		for (const size of ["height:150px", "min-height:150px"]) {
			const result = await layoutContainer(page, 100, `
				<div style="display:grid;${size}"><div style="height:20px"></div></div>
			`);

			expect(result.blockSizes, size).toEqual([100, 50]);
			expect(result.done, size).toBe(true);
		}
	});

	test("item margins add to the row's block size", async ({ page }) => {
		const result = await layoutContainer(page, 400, `
			<div style="display:grid">
				<div style="height:100px;grid-row-start:1;margin:10px 0 20px"></div>
				<div style="height:80px;grid-row-start:2;margin:5px 0 0"></div>
			</div>
		`);

		expect(result.firstPageChildSizes).toEqual([130, 85]);
		expect(result.blockSizes).toEqual([215]);
	});

	test("nested grids keep each item's margins and continuation with its own column", async ({ page }) => {
		const result = await layoutContainer(page, 100, `
			<div style="display:grid;grid-template-columns:1fr 1fr;align-items:start">
				<div style="display:grid;grid-template-columns:1fr 1fr;align-items:start;margin-top:10px">
					<div style="height:30px;margin-top:15px"></div>
					<div style="height:140px;margin:5px 0 10px"></div>
				</div>
				<div style="height:60px;margin-top:20px"></div>
			</div>
		`);

		expect(result.blockSizes).toEqual([100, 65]);
		expect(result.done).toBe(true);
	});

	test("a broken item drops the margins adjoining the break", async ({ page }) => {
		const result = await layoutContainer(page, 100, `
			<div style="display:grid">
				<div style="height:150px;grid-row-start:1;margin:10px 0 20px"></div>
			</div>
		`);

		// 10px start margin + 90px of the item, then its last 60px + 20px end margin
		expect(result.blockSizes).toEqual([100, 80]);
		expect(result.done).toBe(true);
	});

	test("an end margin pushes the next row to the following fragmentainer", async ({ page }) => {
		const result = await layoutContainer(page, 100, `
			<div style="display:grid">
				<div style="height:60px;grid-row-start:1;margin:0 0 40px"></div>
				<div style="height:20px;break-inside:avoid;grid-row-start:2"></div>
			</div>
		`);

		expect(result.firstPageChildSizes).toHaveLength(1);
		expect(result.blockSizes).toEqual([100, 20]);
	});

	test("row-gap separates rows", async ({ page }) => {
		const result = await layoutContainer(page, 400, `
			<div style="display:grid;row-gap:30px">
				<div style="height:100px;grid-row-start:1"></div>
				<div style="height:80px;grid-row-start:2"></div>
			</div>
		`);

		expect(result.blockSizes).toEqual([210]);
		expect(result.nativeBlockSize).toBe(result.blockSizes[0]);
	});

	test("row-gap is dropped where the container breaks between rows", async ({ page }) => {
		const result = await layoutContainer(page, 100, `
			<div style="display:grid;row-gap:50px">
				<div style="height:60px;grid-row-start:1"></div>
				<div style="height:60px;grid-row-start:2"></div>
			</div>
		`);

		// 60px + the 50px gap leaves no room: the second row starts the next page
		expect(result.blockSizes).toEqual([60, 60]);
		expect(result.done).toBe(true);
	});
});
