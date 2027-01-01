import { test, expect } from "../browser-fixture.js";

test.describe("Phase 8: Forced breaks", () => {
	test("break-before: page forces a page break", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
        <div style="height:50px;break-before:page;margin:0;padding:0"></div>
        <div style="height:50px;margin:0;padding:0"></div>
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

			const res = {
				pageCount: pages.length,
				page0ChildCount: pages[0].childFragments.length,
				page0BlockSize: pages[0].blockSize,
				page0HasBreakToken: !!pages[0].breakToken,
				page0IsForcedBreak: pages[0].breakToken?.childBreakTokens?.[0]?.isForcedBreak ?? false,
				page1ChildCount: pages[1].childFragments.length,
				page1BlockSize: pages[1].blockSize,
			};

			container.remove();
			return res;
		});

		expect(result.pageCount).toBe(2);
		expect(result.page0ChildCount).toBe(1);
		expect(result.page0BlockSize).toBe(50);
		expect(result.page0HasBreakToken).toBe(true);
		expect(result.page0IsForcedBreak).toBe(true);
		expect(result.page1ChildCount).toBe(2);
		expect(result.page1BlockSize).toBe(100);
	});

	test("break-before: column forces a break", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
        <div style="height:50px;break-before:column;margin:0;padding:0"></div>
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

			const res = { pageCount: pages.length };
			container.remove();
			return res;
		});

		expect(result.pageCount).toBe(2);
	});

	test("break-before: page forces a break (always equivalent)", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
        <div style="height:50px;break-before:page;margin:0;padding:0"></div>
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

			const res = { pageCount: pages.length };
			container.remove();
			return res;
		});

		expect(result.pageCount).toBe(2);
	});

	test("break-after: page forces a break after the element", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:50px;break-after:page;margin:0;padding:0"></div>
        <div style="height:50px;margin:0;padding:0"></div>
        <div style="height:50px;margin:0;padding:0"></div>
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

			const res = {
				pageCount: pages.length,
				page0ChildCount: pages[0].childFragments.length,
				page0BlockSize: pages[0].blockSize,
				page1ChildCount: pages[1].childFragments.length,
			};

			container.remove();
			return res;
		});

		expect(result.pageCount).toBe(2);
		expect(result.page0ChildCount).toBe(1);
		expect(result.page0BlockSize).toBe(50);
		expect(result.page1ChildCount).toBe(2);
	});

	test("break-before on first child does nothing (already at top)", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:50px;break-before:page;margin:0;padding:0"></div>
        <div style="height:50px;margin:0;padding:0"></div>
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

			const res = {
				pageCount: pages.length,
				page0ChildCount: pages[0].childFragments.length,
			};

			container.remove();
			return res;
		});

		expect(result.pageCount).toBe(1);
		expect(result.page0ChildCount).toBe(2);
	});

	test("break-after on last child does nothing", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
        <div style="height:50px;break-after:page;margin:0;padding:0"></div>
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

			const res = { pageCount: pages.length };
			container.remove();
			return res;
		});

		expect(result.pageCount).toBe(1);
	});

	test("multiple forced breaks produce multiple pages", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
        <div style="height:50px;break-before:page;margin:0;padding:0"></div>
        <div style="height:50px;break-before:page;margin:0;padding:0"></div>
        <div style="height:50px;margin:0;padding:0"></div>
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

			const res = {
				pageCount: pages.length,
				page0ChildCount: pages[0].childFragments.length,
				page1ChildCount: pages[1].childFragments.length,
				page2ChildCount: pages[2].childFragments.length,
			};

			container.remove();
			return res;
		});

		expect(result.pageCount).toBe(3);
		expect(result.page0ChildCount).toBe(1);
		expect(result.page1ChildCount).toBe(1);
		expect(result.page2ChildCount).toBe(2);
	});

	test("break-before: avoid does not force a break", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:50px;margin:0;padding:0"></div>
        <div style="height:50px;break-before:avoid;margin:0;padding:0"></div>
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

			const res = { pageCount: pages.length };
			container.remove();
			return res;
		});

		expect(result.pageCount).toBe(1);
	});

	test("a forced break where the page has no room left keeps the margin after it", async ({ page }) => {
		const offsets = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const offsetAfter = (height) => {
				const template = document.createElement("template");
				template.innerHTML = `<main>
					<div style="height:${height}px"></div>
					<div style="height:50px;margin-top:80px;break-before:page"></div>
				</main>`;
				const flow = new Fragmenter(template.content, { width: 300, height: 300 });
				flow.flow();
				const [main] = flow.fragments[1].childFragments;
				flow.destroy();
				return main.childFragments[0].blockOffset;
			};
			return { marginOverflows: offsetAfter(260), pageIsFull: offsetAfter(300) };
		});

		expect(offsets).toEqual({ marginOverflows: 80, pageIsFull: 80 });
	});
});

test("break-after on a last child propagates to the boxes it ends", async ({ page }) => {
	const pages = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("@page { size: 300px } .last { break-after: page }");
		const content = document.createRange().createContextualFragment(`
			<section><div><p>one</p><p class="last">two</p></div></section>
			<section><p>three</p><p class="last">four</p></section>
		`);
		const flow = new Fragmenter(content, { styles: [sheet] });
		document.body.append(...flow);
		const text = [...document.querySelectorAll("fragment-container")].map((el) => el.textContent.replace(/\s+/g, " ").trim());
		flow.destroy();
		return text;
	});
	expect(pages).toEqual(["onetwo", "threefour"]);
});
