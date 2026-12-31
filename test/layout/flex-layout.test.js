import { test, expect } from "../browser-fixture.js";
import { layoutContainer } from "../fixtures/layout-container.js";

test.describe("layoutFlexContainer", () => {
	test("dispatches flex nodes to the flex algorithm", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getLayoutAlgorithm } = await import("/src/layout/layout-driver.js");
			const { FlexAlgorithm } = await import("/src/algorithms/flex-container.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = '<div style="display:flex;margin:0;padding:0"></div>';
			document.body.appendChild(container);

			const node = new ElementLayoutNode(container.firstElementChild);
			const algoName = getLayoutAlgorithm(node).name;

			container.remove();
			return { algoName, expectedName: FlexAlgorithm.name };
		});

		expect(result.algoName).toBe(result.expectedName);
	});

	test("lays out single-line row flex items as parallel flows", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="display:flex;margin:0;padding:0">
        <div style="height:100px;margin:0;padding:0"></div>
        <div style="height:80px;margin:0;padding:0"></div>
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
				childCount: result.fragment.childFragments.length,
				lineChildCount: result.fragment.childFragments[0].childFragments.length,
				lineBlockSize: result.fragment.childFragments[0].blockSize,
			};

			container.remove();
			return out;
		});

		expect(result.childCount).toBe(1);
		expect(result.lineChildCount).toBe(2);
		expect(result.lineBlockSize).toBe(100);
	});

	test("flex-wrap: wrap splits overflowing items onto multiple lines", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			// Three 250px items in a 600px container: two fit on line 1, the third wraps.
			container.innerHTML = `<div style="display:flex;flex-wrap:wrap;column-gap:0;margin:0;padding:0">
        <div style="width:250px;flex-shrink:0;height:40px;margin:0;padding:0"></div>
        <div style="width:250px;flex-shrink:0;height:40px;margin:0;padding:0"></div>
        <div style="width:250px;flex-shrink:0;height:40px;margin:0;padding:0"></div>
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
				lineCount: result.fragment.childFragments.length,
				lineItemCounts: result.fragment.childFragments.map((l) => l.childFragments.length),
				totalBlockSize: result.fragment.blockSize,
			};
			container.remove();
			return out;
		});

		expect(result.lineCount).toBe(2);
		expect(result.lineItemCounts).toEqual([2, 1]);
		// Two 40px lines stack to 80px.
		expect(result.totalBlockSize).toBe(80);
	});

	test("flex-wrap: wrap keeps items on one line when they fit", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			// Two 250px items fit within 600px — no wrap even though wrap is allowed.
			container.innerHTML = `<div style="display:flex;flex-wrap:wrap;column-gap:0;margin:0;padding:0">
        <div style="width:250px;flex-shrink:0;height:40px;margin:0;padding:0"></div>
        <div style="width:250px;flex-shrink:0;height:40px;margin:0;padding:0"></div>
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

			const out = { lineCount: result.fragment.childFragments.length };
			container.remove();
			return out;
		});

		expect(result.lineCount).toBe(1);
	});

	test("items fragment independently (parallel flows)", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="display:flex;margin:0;padding:0">
        <div style="height:200px;margin:0;padding:0"></div>
        <div style="height:50px;margin:0;padding:0"></div>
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

			const line = result.fragment.childFragments[0];
			const out = {
				lineBlockSize: line.blockSize,
				hasBreakToken: !!result.breakToken,
			};

			container.remove();
			return out;
		});

		expect(result.lineBlockSize).toBe(100);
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
			container.innerHTML = `<div style="display:flex;margin:0;padding:0">
        <div style="height:200px;margin:0;padding:0"></div>
        <div style="height:50px;margin:0;padding:0"></div>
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

			const lineToken = result.breakToken.childBreakTokens[0];
			const itemTokens = lineToken.childBreakTokens;
			const completedCount = itemTokens.filter((t) => t.isAtBlockEnd).length;
			const brokeCount = itemTokens.filter((t) => !t.isAtBlockEnd).length;

			container.remove();
			return {
				hasLineToken: !!lineToken,
				completedCount,
				brokeCount,
			};
		});

		expect(result.hasLineToken).toBe(true);
		expect(result.completedCount).toBe(1);
		expect(result.brokeCount).toBe(1);
	});

	test("break token has kFlexData", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="display:flex;margin:0;padding:0">
        <div style="height:200px;margin:0;padding:0"></div>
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
			};

			container.remove();
			return out;
		});

		expect(result.hasBreakToken).toBe(true);
		expect(result.algorithmDataType).toBe("FlexData");
	});

	test("column flex lays out its items in sequence", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="display:flex;flex-direction:column;margin:0;padding:0">
        <div style="height:100px;margin:0;padding:0"></div>
        <div style="height:100px;margin:0;padding:0"></div>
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
				blockSize: result.fragment.blockSize,
				breakToken: result.breakToken,
			};

			container.remove();
			return out;
		});

		expect(result.blockSize).toBe(200);
		expect(result.breakToken).toBe(null);
	});

	test("column flex fragments across pages", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="display:flex;flex-direction:column;margin:0;padding:0">
        <div style="height:100px;margin:0;padding:0"></div>
        <div style="height:100px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 150,
				fragmentainerBlockSize: 150,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "page",
			});
			const AlgoClass = getLayoutAlgorithm(root);
			const result = runLayoutGenerator(new AlgoClass(root, cs, null));

			const out = {
				hasBreakToken: !!result.breakToken,
			};

			container.remove();
			return out;
		});

		expect(result.hasBreakToken).toBe(true);
	});

	test("empty flex container produces zero-height fragment", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = '<div style="display:flex;margin:0;padding:0"></div>';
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

	test("does not infinitely recurse for column flex", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator, getLayoutAlgorithm } =
				await import("/src/layout/layout-driver.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="display:flex;flex-direction:column;margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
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

			container.remove();
			return { hasFragment: !!result.fragment };
		});

		expect(result.hasFragment).toBe(true);
	});

	test("a broken flex line resumes its items instead of re-laying from scratch", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { runLayoutGenerator } = await import("/src/layout/layout-driver.js");
			const { FlexAlgorithm } = await import("/src/algorithms/flex-container.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { flexNode, blockNode } = await import("/test/fixtures/nodes.js");

			const root = flexNode({
				flexDirection: "row",
				children: [blockNode({ blockSize: 160 }), blockNode({ blockSize: 40 })],
			});
			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 100,
				fragmentainerBlockSize: 100,
				blockOffsetInFragmentainer: 0,
				blockFragmentationType: "page",
			});

			const page0 = runLayoutGenerator(new FlexAlgorithm(root, cs, null));
			const page1 = runLayoutGenerator(new FlexAlgorithm(root, cs, page0.breakToken));

			const line1 = page1.fragment.childFragments[0];
			return {
				tallSlice: line1?.childFragments[0]?.blockSize ?? null,
				shortSlice: line1?.childFragments[1]?.blockSize ?? null,
				resolvedDone: page1.breakToken === null,
			};
		});
		// The tall item resumes and emits only its 60px remainder; the completed
		// short item emits nothing — no re-lay of already-rendered content.
		expect(result.tallSlice).toBe(60);
		expect(result.shortSlice).toBe(0);
		expect(result.resolvedDone).toBe(true);
	});

	test("item margins add to the line's block size", async ({ page }) => {
		const result = await layoutContainer(page, 400, `
			<div style="display:flex;flex-wrap:wrap">
				<div style="height:100px;width:600px;margin:10px 0 20px"></div>
				<div style="height:80px;width:600px;margin:5px 0 0"></div>
			</div>
		`);

		expect(result.firstPageChildSizes).toEqual([130, 85]);
		expect(result.blockSizes).toEqual([215]);
	});

	test("parallel items reserve the line's end padding and resume with their own margins", async ({ page }) => {
		const result = await layoutContainer(page, 100, `
			<div style="display:flex;padding-bottom:10px">
				<div style="width:200px;height:40px;margin-top:20px"></div>
				<div style="width:400px;height:100px;margin:10px 0 5px"></div>
			</div>
		`);

		expect(result.blockSizes).toEqual([90, 35]);
		expect(result.done).toBe(true);
	});

	test("a broken item drops the margins adjoining the break", async ({ page }) => {
		const result = await layoutContainer(page, 100, `
			<div style="display:flex;flex-wrap:wrap">
				<div style="height:150px;width:600px;margin:10px 0 20px"></div>
			</div>
		`);

		// 10px start margin + 90px of the item, then its last 60px + 20px end margin
		expect(result.blockSizes).toEqual([100, 80]);
		expect(result.done).toBe(true);
	});

	test("an end margin pushes the next line to the following fragmentainer", async ({ page }) => {
		const result = await layoutContainer(page, 100, `
			<div style="display:flex;flex-wrap:wrap">
				<div style="height:60px;width:600px;margin:0 0 40px"></div>
				<div style="height:20px;break-inside:avoid;width:600px"></div>
			</div>
		`);

		expect(result.firstPageChildSizes).toHaveLength(1);
		expect(result.blockSizes).toEqual([100, 20]);
	});

	test("a row container's padding, border and height count across fragmentainers", async ({ page }) => {
		const padded = await layoutContainer(page, 100, `
			<div style="display:flex;padding:10px 0;border:5px solid">
				<div style="height:150px"></div>
			</div>
		`);
		expect(padded.blockSizes).toEqual([85, 95]);
		expect(padded.done).toBe(true);

		const sized = await layoutContainer(page, 100, `
			<div style="display:flex;height:150px"><div style="height:20px"></div></div>
		`);
		expect(sized.blockSizes).toEqual([100, 50]);
		expect(sized.done).toBe(true);
	});

	test("a fixed-height or max-height row container caps its box and overflows in parallel", async ({
		page,
	}) => {
		for (const size of ["height:50px", "max-height:50px"]) {
			const html = `<div style="display:flex;${size}"><div style="height:120px"></div></div>`;

			const unfragmented = await layoutContainer(page, 200, html);
			expect(unfragmented.blockSizes, size).toEqual([50]);
			expect(unfragmented.nativeBlockSize, size).toBe(50);
			expect(unfragmented.done, size).toBe(true);

			const fragmented = await layoutContainer(page, 100, html);
			expect(fragmented.blockSizes, size).toEqual([50, 0]);
			expect(fragmented.done, size).toBe(true);
		}
	});

	test("a row container whose insets exceed the fragmentainer does not clamp child space negative", async ({
		page,
	}) => {
		const split = await layoutContainer(page, 100, `
			<div style="display:flex;padding:60px 0">
				<div style="height:80px"></div>
			</div>
		`);
		expect(split.blockSizes).toEqual([100, 100]);
		expect(split.done).toBe(true);

		const single = await layoutContainer(page, 100, `
			<div style="display:flex;padding:60px 0">
				<div style="height:20px"></div>
			</div>
		`);
		expect(single.blockSizes).toEqual([140]);
		expect(single.nativeBlockSize).toBe(140);
		expect(single.done).toBe(true);
	});

	test("row-gap separates lines", async ({ page }) => {
		const result = await layoutContainer(page, 400, `
			<div style="display:flex;flex-wrap:wrap;row-gap:30px">
				<div style="height:100px;width:600px"></div>
				<div style="height:80px;width:600px"></div>
			</div>
		`);

		expect(result.blockSizes).toEqual([210]);
		expect(result.nativeBlockSize).toBe(result.blockSizes[0]);
	});

	test("lines wrap at the container's content width, item margins included", async ({ page }) => {
		const items = '<div style="height:60px;width:100px;margin:0 25px"></div>'.repeat(4);
		const result = await layoutContainer(page, 400, `
			<div style="display:flex;flex-wrap:wrap;box-sizing:border-box;width:400px;padding:0 50px">${items}</div>
		`);

		expect(result.blockSizes).toEqual([120]);
	});

	test("row-gap is dropped where the container breaks between lines", async ({ page }) => {
		const result = await layoutContainer(page, 100, `
			<div style="display:flex;flex-wrap:wrap;row-gap:50px">
				<div style="height:60px;width:600px"></div>
				<div style="height:60px;width:600px"></div>
			</div>
		`);

		// 60px + the 50px gap leaves no room: the second line starts the next page
		expect(result.blockSizes).toEqual([60, 60]);
		expect(result.done).toBe(true);
	});

	test("column flex item margins do not collapse", async ({ page }) => {
		const result = await layoutContainer(page, 400, `
			<div style="display:flex;flex-direction:column">
				<div style="height:100px;margin:10px 0 20px"></div>
				<div style="height:80px;margin:30px 0 0"></div>
			</div>
		`);

		expect(result.blockSizes).toEqual([240]);
		expect(result.nativeBlockSize).toBe(result.blockSizes[0]);
	});

	test("column flex row-gap separates items", async ({ page }) => {
		const result = await layoutContainer(page, 400, `
			<div style="display:flex;flex-direction:column;row-gap:30px">
				<div style="height:100px"></div>
				<div style="height:80px"></div>
			</div>
		`);

		expect(result.blockSizes).toEqual([210]);
		expect(result.nativeBlockSize).toBe(result.blockSizes[0]);
	});

	test("column flex row-gap is dropped where the container breaks between items", async ({
		page,
	}) => {
		const result = await layoutContainer(page, 100, `
			<div style="display:flex;flex-direction:column;row-gap:50px">
				<div style="height:60px;flex:none"></div>
				<div style="height:60px;flex:none"></div>
			</div>
		`);

		// 60px + the 50px gap leaves no room: the second item starts the next page
		expect(result.blockSizes).toEqual([60, 60]);
		expect(result.done).toBe(true);
	});

	test("a column container's insets and height count across fragmentainers", async ({ page }) => {
		const padded = await layoutContainer(page, 100, `
			<div style="display:flex;flex-direction:column;padding:10px 0;border:5px solid">
				<div style="height:60px;flex:none"></div>
				<div style="height:60px;flex:none"></div>
			</div>
		`);
		expect(padded.blockSizes).toEqual([100, 50]);
		expect(padded.done).toBe(true);

		const sized = await layoutContainer(page, 100, `
			<div style="display:flex;flex-direction:column;height:150px">
				<div style="height:20px;flex:none"></div>
			</div>
		`);
		expect(sized.blockSizes).toEqual([100, 50]);
		expect(sized.done).toBe(true);
	});

	test("column flex does not collapse a child's margin through its item", async ({ page }) => {
		const result = await layoutContainer(page, 400, `
			<div style="display:flex;flex-direction:column">
				<div><p style="height:50px;margin:20px 0"></p></div>
				<div><p style="height:50px;margin:20px 0"></p></div>
			</div>
		`);

		expect(result.blockSizes).toEqual([180]);
		expect(result.nativeBlockSize).toBe(result.blockSizes[0]);
	});
});
