import { test, expect } from "../browser-fixture.js";

test.describe("Phase 4: Monolithic content", () => {
	test("pushes a monolithic element to the next page when it does not fit", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
        <img style="height:300px;width:100px;display:block;margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const out = {
				p0ChildCount: pages[0].childFragments.length,
				p0BlockSize: pages[0].blockSize,
				p0HasBreakToken: !!pages[0].breakToken,
				p0BreakBefore: pages[0].breakToken?.childBreakTokens[0]?.isBreakBefore ?? false,
				p1ChildCount: pages[1].childFragments.length,
				p1Child0BlockSize: pages[1].childFragments[0].blockSize,
				pagesAtLeast3: pages.length >= 3,
			};

			container.remove();
			return out;
		});

		// Page 1: just the div (img pushed)
		expect(result.p0ChildCount).toBe(1);
		expect(result.p0BlockSize).toBe(50);
		expect(result.p0HasBreakToken).toBe(true);
		expect(result.p0BreakBefore).toBe(true);

		// Page 2: img sliced to 200px (last resort: monolithic exceeds page)
		expect(result.p1ChildCount).toBe(1);
		expect(result.p1Child0BlockSize).toBe(200);

		// Page 3: remaining 100px of img + after (50px)
		expect(result.pagesAtLeast3).toBe(true);
	});

	test("slices a nested image after ancestor padding on an empty page", async ({ page }) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const root = document.createElement("div");
			root.style.paddingTop = "30px";
			root.innerHTML =
				'<div><img style="display:block;width:100px;height:300px"></div><div>After</div>';
			const flow = new Fragmenter(root, { width: 300, height: 200, type: "page" });
			const result = Array.from(flow, (el) => ({
				image: !!el.querySelector("img"),
				text: el.textContent.trim(),
			}));
			flow.destroy();
			return result;
		});

		expect(pages).toEqual([
			{ image: true, text: "" },
			{ image: true, text: "After" },
		]);
	});

	test("pushes a nested image when a preceding sibling occupies the page", async ({ page }) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const root = document.createElement("div");
			root.style.paddingTop = "30px";
			root.innerHTML = `<div style="height:50px">Before</div>
				<div><img style="display:block;width:100px;height:150px"></div>`;
			const flow = new Fragmenter(root, { width: 300, height: 200, type: "page" });
			const result = Array.from(flow, (el) => !!el.querySelector("img"));
			flow.destroy();
			return result;
		});

		expect(pages).toEqual([false, true]);
	});

	test("slices monolithic at page boundary when it exceeds the page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <img style="height:500px;width:100px;display:block;margin:0;padding:0">
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const out = {
				pageCount: pages.length,
				p0Child0BlockSize: pages[0].childFragments[0].blockSize,
				p1Child0BlockSize: pages[1].childFragments[0].blockSize,
				p2Child0BlockSize: pages[2].childFragments[0].blockSize,
			};

			container.remove();
			return out;
		});

		expect(result.pageCount).toBe(3);
		expect(result.p0Child0BlockSize).toBe(200);
		expect(result.p1Child0BlockSize).toBe(200);
		expect(result.p2Child0BlockSize).toBe(100);
	});

	test("monolithic elements produce break tokens when sliced in page mode", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <img style="height:500px;width:100px;display:block;margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const out = {
				p0Child0HasBreakToken: !!pages[0].childFragments[0].breakToken,
				p0Child0ConsumedBlockSize: pages[0].childFragments[0].breakToken?.consumedBlockSize ?? null,
			};

			container.remove();
			return out;
		});

		expect(result.p0Child0HasBreakToken).toBe(true);
		expect(result.p0Child0ConsumedBlockSize).toBe(200);
	});

	test("pushes scrollable monolithic then slices if exceeds page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:100px;margin:0;padding:0"></div>
        <div style="height:200px;overflow-y:scroll;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 150,
					fragmentainerBlockSize: 150,
					blockFragmentationType: "page",
				}),
			);

			const out = {
				p0ChildCount: pages[0].childFragments.length,
				p1Child0BlockSize: pages[1].childFragments[0].blockSize,
				pagesAtLeast3: pages.length >= 3,
			};

			container.remove();
			return out;
		});

		expect(result.p0ChildCount).toBe(1); // just header
		expect(result.p1Child0BlockSize).toBe(150); // scroller sliced
		expect(result.pagesAtLeast3).toBe(true); // remaining scroller on page 3
	});

	test("splits an auto-height scroll container between children", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const paginate = (style) => {
				const root = document.createElement("div");
				const children = [1, 2, 3, 4, 5].map((n) => `<div style="height:50px">${n}</div>`);
				root.innerHTML = `<div style="height:100px">0</div><div style="${style}">${children.join("")}</div>`;
				const flow = new Fragmenter(root, { width: 300, height: 200, type: "page" });
				const pages = Array.from(flow, (el) => el.textContent);
				flow.destroy();
				return pages;
			};
			return [paginate("overflow-x:auto"), paginate("overflow-x:hidden")];
		});

		expect(result).toEqual([["012", "345"], ["012", "345"]]);
	});

	test("monolithic element that fits is placed normally", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <img style="height:100px;width:100px;display:block;margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const out = {
				pageCount: pages.length,
				p0ChildCount: pages[0].childFragments.length,
			};

			container.remove();
			return out;
		});

		expect(result.pageCount).toBe(1);
		expect(result.p0ChildCount).toBe(2);
	});

	test("a box whose block flow direction differs from its parent's is monolithic", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
			const { isMonolithic } = await import("/src/layout/layout-helpers.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div>
        <div style="writing-mode:vertical-rl;height:150px">
          <div style="writing-mode:vertical-lr;inline-size:50px"></div>
        </div>
      </div>`;
			document.body.appendChild(container);

			const vertical = new ElementLayoutNode(container.firstElementChild).children[0];
			const out = {
				perpendicular: isMonolithic(vertical),
				reversed: isMonolithic(vertical.children[0]),
			};
			container.remove();
			return out;
		});

		expect(result).toEqual({ perpendicular: true, reversed: true });
	});

	test("a row with a rotated header cell takes the header's height in the flow", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div>
        <table style="border-collapse:collapse"><tr>
          <th style="writing-mode:vertical-rl;height:120px;padding:0">Header</th>
          <td style="padding:0">x</td>
        </tr></table>
        <div style="height:10px"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 1000,
					fragmentainerBlockSize: 1000,
					blockFragmentationType: "page",
				}),
			);
			const blockSizes = pages[0].childFragments.map((f) => f.blockSize);
			container.remove();
			return blockSizes;
		});

		expect(result).toEqual([120, 10]);
	});

	test("a monolithic element with block children is not fragmented", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			// overflow:hidden + explicit height ⇒ monolithic. It has two block
			// children summing to 300px; they must NOT be fragmented across pages.
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="overflow:hidden;height:300px;margin:0;padding:0">
          <div style="height:150px;margin:0;padding:0"></div>
          <div style="height:150px;margin:0;padding:0"></div>
        </div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const monoP0 = pages[0].childFragments[0];
			const out = {
				pageCount: pages.length,
				p0MonoChildFragments: monoP0.childFragments.length,
				p0MonoBlockSize: monoP0.blockSize,
				p1MonoBlockSize: pages[1]?.childFragments[0]?.blockSize ?? null,
			};
			container.remove();
			return out;
		});

		// The monolithic node is sliced as a unit (200px then 100px), never
		// descended into — so it has no child fragments of its own.
		expect(result.p0MonoChildFragments).toBe(0);
		expect(result.p0MonoBlockSize).toBe(200);
		expect(result.pageCount).toBe(2);
		expect(result.p1MonoBlockSize).toBe(100);
	});
});
