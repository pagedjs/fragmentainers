import { test, expect } from "../browser-fixture.js";

// Per-fragment geometry travels on data-* attributes that the override sheet
// reads through typed attr(); the compositor writes no inline sizing.
test.describe("Fragment geometry attributes", () => {
	test("sizes a fixed-height continuation without inline styles", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				#box { height: 300px; padding: 10px; border: 2px solid black; margin: 0; }
				#box p { height: 40px; margin: 0; }
			`);
			const source = document.createElement("template");
			source.innerHTML = `<div id="box">${"<p>line</p>".repeat(6)}</div>`;
			const flow = new Fragmenter(source.content, { width: 300, height: 200, styles: [sheet] });
			const pages = [...flow];
			for (const el of pages) document.body.appendChild(el);
			const find = (fragment) =>
				fragment.node?.element?.id === "box"
					? fragment
					: fragment.childFragments.map(find).find(Boolean);
			const out = pages.map((el, i) => {
				const box = el.querySelector('#box, [id^="box~"]');
				return {
					laidOut: find(flow.fragments[i]).blockSize,
					height: box.getBoundingClientRect().height,
					attribute: box.getAttribute("data-block-size"),
					style: box.getAttribute("style"),
				};
			});
			for (const el of pages) el.remove();
			flow.destroy();
			return out;
		});

		expect(result.length).toBe(2);
		// Content-box: the attribute excludes the decorations each fragment paints.
		expect(Number(result[0].attribute)).toBe(result[0].laidOut - 12);
		expect(Number(result[1].attribute)).toBe(result[1].laidOut - 12);
		for (const box of result) {
			expect(box.height).toBe(box.laidOut);
			expect(box.style).toBeNull();
		}
		expect(result[0].laidOut + result[1].laidOut).toBe(324);
	});

	test("slices a monolithic box through a clipping wrapper", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { ConstraintSpace, FRAGMENTATION_PAGE } =
				await import("/src/fragmentation/constraint-space.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("#tall { height: 500px; overflow: hidden; margin: 0; }");
			const source = document.createElement("template");
			source.innerHTML = '<div id="tall">tall content</div>';
			// CSS Fragmentation §4.4: pages can slice monolithic overflow as a last resort.
			const flow = new Fragmenter(source.content, {
				styles: [sheet],
				constraintSpace: new ConstraintSpace({
					availableInlineSize: 300,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: FRAGMENTATION_PAGE,
				}),
			});
			const pages = [...flow];
			for (const el of pages) document.body.appendChild(el);
			const out = pages.map((el) => {
				const tall = el.querySelector('#tall, [id^="tall~"]');
				const wrapper = tall.parentElement;
				const wrapperRect = wrapper.getBoundingClientRect();
				const tallRect = tall.getBoundingClientRect();
				const wrapperStyle = getComputedStyle(wrapper);
				return {
					wrapperTag: wrapper.tagName,
					wrapperHeight: wrapperRect.height,
					computedHeight: wrapperStyle.height,
					offset: tallRect.top - wrapperRect.top,
					marginTop: getComputedStyle(tall).marginTop,
					tallHeight: tallRect.height,
					clipped: wrapperStyle.overflowY,
					wrapperStyle: wrapper.getAttribute("style"),
					tallStyle: tall.getAttribute("style"),
				};
			});
			for (const el of pages) el.remove();
			flow.destroy();
			return out;
		});

		expect(result.map((p) => p.wrapperHeight)).toEqual([200, 200, 100]);
		expect(result.map((p) => p.offset)).toEqual([0, -200, -400]);
		for (const p of result) {
			expect(p.wrapperTag).toBe("DIV");
			expect(p.computedHeight).toBe(`${p.wrapperHeight}px`);
			expect(p.marginTop).toBe(`${p.offset}px`);
			expect(p.tallHeight).toBe(500);
			expect(p.clipped).toBe("hidden");
			expect(p.wrapperStyle).toBeNull();
			expect(p.tallStyle).toBeNull();
		}
	});

	test("lays out multicol columns as sized flex items", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				#mc { columns: 2; column-gap: 20px; width: 300px; margin: 0; }
				#mc p { height: 50px; margin: 0; }
			`);
			const source = document.createElement("template");
			source.innerHTML = `<div id="mc">${"<p>row</p>".repeat(12)}</div>`;
			const flow = new Fragmenter(source.content, { width: 300, height: 200, styles: [sheet] });
			const pages = [...flow];
			for (const el of pages) document.body.appendChild(el);
			const out = pages.map((el) => {
				const mc = el.querySelector('#mc, [id^="mc~"]');
				const children = [...mc.children];
				const columns = children.filter((c) => c.hasAttribute("data-column-block-size"));
				const gaps = children.filter((c) => c.hasAttribute("data-column-gap"));
				return {
					display: getComputedStyle(mc).display,
					columnCount: getComputedStyle(mc).columnCount,
					height: mc.getBoundingClientRect().height,
					mcStyle: mc.getAttribute("style"),
					columns: columns.map((c) => {
						const rect = c.getBoundingClientRect();
						return {
							left: rect.left - mc.getBoundingClientRect().left,
							width: rect.width,
							height: rect.height,
							style: c.getAttribute("style"),
						};
					}),
					gaps: gaps.map((g) => ({
						width: g.getBoundingClientRect().width,
						style: g.getAttribute("style"),
					})),
					rows: mc.querySelectorAll("p").length,
				};
			});
			for (const el of pages) el.remove();
			flow.destroy();
			return out;
		});

		expect(result.length).toBe(2);
		expect(result.reduce((n, p) => n + p.rows, 0)).toBe(12);
		const [first] = result;
		expect(first.display).toBe("flex");
		expect(first.columnCount).toBe("auto");
		expect(first.height).toBe(200);
		expect(first.mcStyle).toBeNull();
		expect(first.columns.map((c) => [c.left, c.width, c.height])).toEqual([
			[0, 140, 200],
			[160, 140, 200],
		]);
		expect(first.gaps).toEqual([{ width: 20, style: null }]);
		for (const column of first.columns) expect(column.style).toBeNull();
	});

	test("gives the first fragmentainer its body margin offset", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, PageResolver } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				@page { size: 300px 200px; margin: 0; }
				p { margin: 5px 0 0; height: 150px; }
			`);
			const source = document.createElement("template");
			source.innerHTML = "<p>one</p><p>two</p>";
			const flow = new Fragmenter(source.content, {
				resolver: PageResolver.fromStyleSheets([sheet]),
				styles: [sheet],
			});
			const pages = [...flow];
			for (const el of pages) document.body.appendChild(el);
			const out = pages.map((el) => ({
				attribute: el.getAttribute("data-body-margin-offset"),
				marginTop: getComputedStyle(el).marginTop,
				inlineMargin: el.style.marginBlockStart,
			}));
			for (const el of pages) el.remove();
			flow.destroy();
			return out;
		});

		expect(result.length).toBe(2);
		// The 8px body margin collapses with the paragraph's 5px: 3px remain.
		expect(result[0]).toEqual({ attribute: "3", marginTop: "3px", inlineMargin: "" });
		expect(result[1].attribute).toBeNull();
		expect(result[1].marginTop).toBe("0px");
	});

	test("lets a table continuation size to its rows", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				table { height: 300px; min-height: 300px; border-spacing: 0; margin: 0; }
				td { height: 40px; padding: 0; }
			`);
			const source = document.createElement("template");
			source.innerHTML = `<table>${"<tr><td>row</td></tr>".repeat(8)}</table>`;
			const flow = new Fragmenter(source.content, { width: 300, height: 200, styles: [sheet] });
			const pages = [...flow];
			for (const el of pages) document.body.appendChild(el);
			const out = pages.map((el) => {
				const table = el.querySelector("table");
				return {
					continuation: table.hasAttribute("data-table-continuation"),
					height: table.getBoundingClientRect().height,
					rows: table.querySelectorAll("tr").length,
					style: table.getAttribute("style"),
				};
			});
			for (const el of pages) el.remove();
			flow.destroy();
			return out;
		});

		expect(result.length).toBe(2);
		expect(result[0].continuation).toBe(false);
		expect(result[1].continuation).toBe(true);
		expect(result[1].height).toBe(result[1].rows * 40);
		expect(result[1].style).toBeNull();
	});
});
