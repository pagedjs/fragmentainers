import { test, expect } from "../browser-fixture.js";

test.describe("Overflow fixes: margin truncation at breaks", () => {
	test("trailing margin is truncated when a child breaks", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const words = Array.from({ length: 100 }, () => "word").join(" ");
			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <p style="width:200px;font:16px monospace;line-height:20px;margin:0 0 16px 0;padding:0">${words}</p>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 100,
					fragmentainerBlockSize: 100,
					blockFragmentationType: "page",
				}),
			);

			const r = {
				length: pages.length,
				p0BlockSize: pages[0].blockSize,
			};
			container.remove();
			return r;
		});

		expect(result.length > 1).toBeTruthy();
		expect(result.p0BlockSize <= 100).toBeTruthy();
	});

	test("trailing margin is truncated when next sibling is pushed", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:90px;margin:0 0 20px 0;padding:0"></div>
        <div style="height:50px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 100,
					fragmentainerBlockSize: 100,
					blockFragmentationType: "page",
				}),
			);

			const r = { p0BlockSize: pages[0].blockSize };
			container.remove();
			return r;
		});

		expect(result.p0BlockSize <= 100).toBeTruthy();
	});

	test("trailing margin is included when all children fit", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:30px;margin:0 0 10px 0;padding:0"></div>
        <div style="height:30px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const r = {
				length: pages.length,
				p0BlockSize: pages[0].blockSize,
			};
			container.remove();
			return r;
		});

		expect(result.length).toBe(1);
		expect(result.p0BlockSize >= 70).toBeTruthy();
	});
});

test.describe("Margin truncation at break boundaries (CSS Fragmentation L3 §5.2)", () => {
	test("truncateMarginBlockStart is set on first child of a continuation fragment", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			// Two children: first fills the page, second is pushed and has a margin
			container.innerHTML = `<div style="margin:0;padding:0">
				<div style="height:90px;margin:0;padding:0"></div>
				<div style="height:50px;margin:20px 0 0 0;padding:0"></div>
			</div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 100,
					fragmentainerBlockSize: 100,
					blockFragmentationType: "page",
				}),
			);

			// Page 2: the second div should have its margin truncated
			const r = {
				pageCount: pages.length,
				p1FirstChildTruncated: pages[1].childFragments[0]?.truncateMarginBlockStart ?? null,
			};
			container.remove();
			return r;
		});

		expect(result.pageCount).toBe(2);
		expect(result.p1FirstChildTruncated).toBe(true);
	});

	test("a margin collapsed through its parents is truncated at a page top", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const root = document.createElement("div");
			root.innerHTML = `<div style="height:90px"></div>
				<section><div><h2 style="margin:20px 0 0;height:30px">x</h2></div></section>`;
			const flow = new Fragmenter(root, { width: 200, height: 100, type: "page" });
			const second = [...flow][1];
			document.body.append(second);
			const h2 = second.querySelector("h2");
			const out = {
				top: h2.getBoundingClientRect().top - second.getBoundingClientRect().top,
				sectionTruncated: second.querySelector("section").hasAttribute("data-truncate-margin"),
				divTruncated: second.querySelector("div").hasAttribute("data-truncate-margin"),
				h2Truncated: h2.hasAttribute("data-truncate-margin"),
			};
			second.remove();
			flow.destroy();
			return out;
		});

		expect(result).toEqual({
			top: 0,
			sectionTruncated: false,
			divTruncated: false,
			h2Truncated: true,
		});
	});

	test("through-margin truncation zeros mixed margins and stops at a BFC", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const root = document.createElement("div");
			root.innerHTML =
				'<div style="height:90px"></div><section><div class="pos" style="margin:25px 0 0"><div class="bfc" style="display:flow-root;margin:-10px 0 0"><h2 style="margin:15px 0 0;height:30px">x</h2></div></div></section>';
			const flow = new Fragmenter(root, { width: 200, height: 100, type: "page" });
			const second = [...flow][1];
			document.body.append(second);
			const pageTop = second.getBoundingClientRect().top;
			const bfc = second.querySelector(".bfc");
			const h2 = second.querySelector("h2");
			const out = {
				bfcTop: bfc.getBoundingClientRect().top - pageTop,
				h2Top: h2.getBoundingClientRect().top - pageTop,
				sectionTruncated: second.querySelector("section").hasAttribute("data-truncate-margin"),
				posTruncated: second.querySelector(".pos").hasAttribute("data-truncate-margin"),
				bfcTruncated: bfc.hasAttribute("data-truncate-margin"),
				h2Truncated: h2.hasAttribute("data-truncate-margin"),
			};
			second.remove();
			flow.destroy();
			return out;
		});

		expect(result).toEqual({
			bfcTop: 0,
			h2Top: 15,
			sectionTruncated: false,
			posTruncated: true,
			bfcTruncated: true,
			h2Truncated: false,
		});
	});

	test("truncateMarginBlockStart is NOT set on first child of the first fragment", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			container.innerHTML = `<div style="margin:0;padding:0">
				<div style="height:50px;margin:10px 0 0 0;padding:0"></div>
			</div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const r = {
				pageCount: pages.length,
				firstChildTruncated: pages[0].childFragments[0]?.truncateMarginBlockStart ?? false,
			};
			container.remove();
			return r;
		});

		expect(result.pageCount).toBe(1);
		expect(result.firstChildTruncated).toBe(false);
	});

	test("truncateMarginBlockStart is NOT set after a forced break", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			container.innerHTML = `<div style="margin:0;padding:0">
				<div style="height:50px;margin:0;padding:0"></div>
				<div style="height:50px;margin:20px 0 0 0;padding:0;break-before:page"></div>
			</div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const p1FirstChild = pages[1].childFragments[0];
			const r = {
				pageCount: pages.length,
				p1FirstChildTruncated: p1FirstChild?.truncateMarginBlockStart ?? false,
				// Forced-break margin is preserved per CSS Frag L3 §5.2, so the
				// child's 20px margin-block-start must be reserved in blockOffset.
				p1FirstChildBlockOffset: p1FirstChild?.blockOffset ?? null,
			};
			container.remove();
			return r;
		});

		expect(result.pageCount).toBe(2);
		expect(result.p1FirstChildTruncated).toBe(false);
		expect(result.p1FirstChildBlockOffset).toBe(20);
	});

	test("truncateMarginBlockEnd is set on last child before an unforced break", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			// First child fits but its margin-end adjoins the break
			container.innerHTML = `<div style="margin:0;padding:0">
				<div style="height:80px;margin:0 0 30px 0;padding:0"></div>
				<div style="height:50px;margin:0;padding:0"></div>
			</div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 100,
					fragmentainerBlockSize: 100,
					blockFragmentationType: "page",
				}),
			);

			// Page 1: the first child's margin-end should be truncated
			const p0Children = pages[0].childFragments;
			const p0LastChild = p0Children[p0Children.length - 1];
			const r = {
				pageCount: pages.length,
				p0LastChildTruncatedEnd: p0LastChild?.truncateMarginBlockEnd ?? null,
			};
			container.remove();
			return r;
		});

		expect(result.pageCount).toBe(2);
		expect(result.p0LastChildTruncatedEnd).toBe(true);
	});

	test("truncateMarginBlockEnd is NOT set when the child itself was split", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const words = Array.from({ length: 100 }, () => "word").join(" ");
			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			// Single child that overflows and splits — data-split-to handles its margin-end
			container.innerHTML = `<div style="margin:0;padding:0">
				<p style="width:200px;font:16px monospace;line-height:20px;margin:0 0 16px 0;padding:0">${words}</p>
			</div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 100,
					fragmentainerBlockSize: 100,
					blockFragmentationType: "page",
				}),
			);

			// The child broke inside — data-split-to handles margin-end, so flag should not be set
			const p0Children = pages[0].childFragments;
			const p0LastChild = p0Children[p0Children.length - 1];
			const r = {
				pageCount: pages.length,
				lastChildHasBreakToken: p0LastChild?.breakToken != null,
				lastChildTruncatedEnd: p0LastChild?.truncateMarginBlockEnd ?? false,
			};
			container.remove();
			return r;
		});

		expect(result.pageCount > 1).toBeTruthy();
		expect(result.lastChildHasBreakToken).toBe(true);
		expect(result.lastChildTruncatedEnd).toBe(false);
	});

	test("truncateMarginBlockEnd is NOT set when all children fit", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			container.innerHTML = `<div style="margin:0;padding:0">
				<div style="height:30px;margin:0 0 10px 0;padding:0"></div>
				<div style="height:30px;margin:0;padding:0"></div>
			</div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const r = {
				pageCount: pages.length,
				child0TruncatedEnd: pages[0].childFragments[0]?.truncateMarginBlockEnd ?? false,
				child1TruncatedEnd: pages[0].childFragments[1]?.truncateMarginBlockEnd ?? false,
			};
			container.remove();
			return r;
		});

		expect(result.pageCount).toBe(1);
		expect(result.child0TruncatedEnd).toBe(false);
		expect(result.child1TruncatedEnd).toBe(false);
	});
});

test.describe("Overflow fixes: availableBlockSize propagation", () => {
	test("inline content respects parent padding reservation", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const words = Array.from({ length: 200 }, () => "word").join(" ");
			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="padding:0 0 20px 0;margin:0">
          <p style="width:200px;font:16px monospace;line-height:20px;margin:0;padding:0">${words}</p>
        </div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const r = { p0BlockSize: pages[0].blockSize };
			container.remove();
			return r;
		});

		expect(result.p0BlockSize <= 200).toBeTruthy();
	});

	test("leaf node respects parent padding reservation", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="padding:0 0 20px 0;margin:0">
          <div style="height:300px;margin:0;padding:0"></div>
        </div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const r = { p0BlockSize: pages[0].blockSize };
			container.remove();
			return r;
		});

		expect(result.p0BlockSize <= 200).toBeTruthy();
	});
});

test.describe("Overflow fixes: insufficient space for inline content", () => {
	test("inline content defers to next page when less than one line fits", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const words = Array.from({ length: 50 }, () => "word").join(" ");
			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:90px;margin:0;padding:0"></div>
        <p style="width:200px;font:16px monospace;line-height:20px;margin:0;padding:0">${words}</p>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 100,
					fragmentainerBlockSize: 100,
					blockFragmentationType: "page",
				}),
			);

			const r = {
				p0BlockSize: pages[0].blockSize,
				length: pages.length,
			};
			container.remove();
			return r;
		});

		expect(result.p0BlockSize <= 100).toBeTruthy();
		expect(result.length >= 2).toBeTruthy();
	});

	test("inline content still places one line at top of empty page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const words = Array.from({ length: 50 }, () => "word").join(" ");
			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <p style="width:200px;font:16px monospace;line-height:20px;margin:0;padding:0">${words}</p>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 15,
					fragmentainerBlockSize: 15,
					blockFragmentationType: "page",
				}),
			);

			const r = {
				length: pages.length,
				p0BlockSize: pages[0].blockSize,
			};
			container.remove();
			return r;
		});

		expect(result.length > 1).toBeTruthy();
		expect(result.p0BlockSize >= 20).toBeTruthy();
	});

	test("margin collapsing works between siblings", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:40px;margin:0 0 20px 0;padding:0"></div>
        <div style="height:40px;margin:15px 0 0 0;padding:0"></div>
        <div style="height:40px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const r = {
				length: pages.length,
				p0BlockSize: pages[0].blockSize,
			};
			container.remove();
			return r;
		});

		expect(result.length).toBe(1);
		expect(result.p0BlockSize).toBe(140);
	});

	test("parent padding is included in fragment blockSize", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:200px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="padding:10px 0;margin:0">
          <div style="height:50px;margin:0;padding:0"></div>
        </div>
      </div>`;
			document.body.appendChild(container);

			const root = new ElementLayoutNode(container.firstElementChild);
			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 200,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);

			const r = {
				length: pages.length,
				p0Child0BlockSize: pages[0].childFragments[0].blockSize,
			};
			container.remove();
			return r;
		});

		expect(result.length).toBe(1);
		expect(result.p0Child0BlockSize).toBe(70);
	});
});
