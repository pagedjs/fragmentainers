import { test, expect } from "../browser-fixture.js";

/**
 * Paginate `html` on 300px by 200px pages and list each page's boxes with an
 * id as `id@blockStart+blockSize`, beside the block size laid out for it.
 */
async function layOut(page, html) {
	return page.evaluate(async (html) => {
		const { Fragmenter } = await import("/src/index.js");
		const template = document.createElement("template");
		template.innerHTML = html;
		const flow = new Fragmenter(template.content, { width: 300, height: 200 });
		const pages = [...flow].map((el) => {
			document.body.appendChild(el);
			const { top } = el.getBoundingClientRect();
			const boxes = [...el.querySelectorAll("[id]")].map((box) => {
				const rect = box.getBoundingClientRect();
				return `${box.id}@${Math.round(rect.top - top)}+${Math.round(rect.height)}`;
			});
			el.remove();
			return boxes.join(" ");
		});
		const sizes = flow.fragments.map((fragment) => fragment.blockSize);
		flow.destroy();
		return { pages, sizes };
	}, html);
}

const absolute = (height) =>
	`<div id="a" style="position:absolute;width:50px;height:${height}px;margin:10px 0"></div>`;
const block = (id, height) => `<div id="${id}" style="height:${height}px"></div>`;

test.describe("Absolutely positioned boxes", () => {
	test("take no space between blocks", async ({ page }) => {
		const result = await layOut(page, `${block("x", 80)}${absolute(50)}${block("y", 80)}`);
		expect(result).toEqual({ pages: ["x@0+80 a@90+50 y@80+80"], sizes: [160] });
	});

	test("take no space in flex and grid containers", async ({ page }) => {
		for (const display of ["flex", "grid"]) {
			const result = await layOut(
				page,
				`<div style="display:${display}">${absolute(150)}${block("x", 40)}</div>${block("z", 100)}`,
			);
			expect(result.sizes).toEqual([140]);
		}
	});

	test("continue on the next page without holding back the content after them", async ({ page }) => {
		const result = await layOut(page, `${block("x", 40)}${absolute(350)}${block("y", 100)}`);
		expect(result.pages).toEqual(["x@0+40 a@50+350 y@40+100", "a~2@-150+350"]);
		expect(result.sizes).toEqual([140, 0]);
	});

	test("break at the page end when an inset places them partway down it", async ({ page }) => {
		const result = await layOut(
			page,
			`${block("x", 100)}<div style="position:relative"><div id="a" style="position:absolute;top:0;width:50px;height:150px"></div>${block("y", 60)}</div>`,
		);
		expect(result.pages).toEqual(["x@0+100 a@100+150 y@100+60", "a~2@-100+150"]);
	});

	test("account for a non-zero block-start inset when breaking", async ({ page }) => {
		const result = await layOut(
			page,
			"<div style=\"position:relative\"><div id=\"a\" style=\"position:absolute;top:80px;width:50px;height:250px\"></div></div>",
		);
		expect(result.pages).toEqual(["a@80+250", "a~2@-120+250"]);
	});

	test("continue a full-height sidebar that is longer than a page", async ({ page }) => {
		const result = await layOut(
			page,
			`<div style="position:relative">
				<div style="position:absolute;top:0;bottom:0">${block("a", 150)}${block("b", 50)}${block("c", 50)}</div>
				${block("x", 200)}${block("y", 100)}
			</div>`,
		);
		expect(result.pages).toEqual(["a@0+150 b@150+50 x@0+200", "c@0+50 y@0+100"]);
	});

	test("start at the page top when their inset puts them past the page end", async ({ page }) => {
		const result = await layOut(
			page,
			`<div style="position:relative"><div id="a" style="position:absolute;top:210px;font:16px/20px serif">a</div>${block("y", 300)}</div>`,
		);
		expect(result.pages).toEqual(["y@0+300", "a@0+20 y~2@-200+300"]);
	});

	test("use the containing block rather than a non-positioned parent", async ({ page }) => {
		const result = await layOut(
			page,
			`${block("x", 120)}<div><div id="a" style="position:absolute;top:0;width:50px;height:150px"></div>${block("y", 60)}</div>`,
		);
		expect(result.pages).toEqual(["x@0+120 a@0+150 y@120+60"]);
	});

	test("keep bottom-anchored boxes unfragmented when they fit in the fragmentainer", async ({ page }) => {
		const result = await layOut(
			page,
			`${block("x", 100)}<div style="position:relative;height:100px"><div id="a" style="position:absolute;bottom:0;width:50px;height:150px"></div></div>`,
		);
		expect(result.pages).toEqual(["x@0+100 a@50+150"]);
	});

	test("continue from flex and grid containers without stalling later lines, rows, or siblings", async ({
		page,
	}) => {
		const layouts = [
			`<div style="display:flex;flex-wrap:wrap">${absolute(300)}<div id="x" style="width:300px;height:40px"></div><div id="y" style="width:300px;height:40px"></div></div>${block("z", 100)}`,
			`<div style="display:flex;flex-direction:column">${absolute(300)}${block("x", 40)}${block("y", 40)}</div>${block("z", 100)}`,
			`<div style="display:grid">${absolute(300)}${block("x", 40)}${block("y", 40)}</div>${block("z", 100)}`,
		];
		for (const html of layouts) {
			const result = await layOut(page, html);
			expect(result.sizes).toEqual([180, 0]);
			expect(result.pages[0]).toContain("y@40+40");
			expect(result.pages[0]).toContain("z@80+100");
			expect(result.pages[1]).toBe("a~2@-190+300");
		}
	});

	test("are placed by their flex or grid container, not the item before them", async ({ page }) => {
		const items = ["x", "y", "z"]
			.map((id) => `<div id="${id}" style="width:300px;height:100px"></div>`)
			.join("");
		for (const display of ["flex", "grid"]) {
			const result = await layOut(
				page,
				`<div style="position:relative;display:${display};flex-wrap:wrap">
					<div id="end" style="position:absolute;bottom:0;height:20px"></div>
					${items}
					<div id="start" style="position:absolute;top:0;height:150px"></div>
				</div>`,
			);
			expect(result.pages).toEqual(["x@0+100 y@100+100 start@0+150", "end@80+20 z@0+100"]);
		}
	});

	test("do not emit ghost clones in flex or grid when a sibling item breaks", async ({ page }) => {
		for (const display of ["flex", "grid"]) {
			const result = await layOut(
				page,
				`<div style="display:${display}">${absolute(40)}<div id="x" style="height:250px"></div></div>`,
			);
			expect(result.pages).toHaveLength(2);
			expect(result.pages[0]).toContain("a@10+40");
			expect(result.pages[1]).not.toContain("a~2");
		}
	});

	test("do not drop a completed container when its monolithic absolute child is pushed", async ({ page }) => {
		const result = await layOut(
			page,
			`${block("x", 150)}<div id="box" style="height:40px"><div id="a" style="position:absolute;width:50px;height:250px;overflow:hidden"></div></div>`,
		);
		expect(result.pages).toEqual(["x@0+150 box@150+40", "box~2@0+0 a@0+250"]);
		expect(result.sizes).toEqual([190, 0]);
	});

	test("take no part in page names", async ({ page }) => {
		const absolute = '<div style="position:absolute;width:50px;height:300px;page:b"></div>';
		const flow = `<p style="page:a">a</p>${absolute}<p style="page:a">a</p>`;
		const names = await page.evaluate(async (sources) => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("@page { size: 300px 200px; margin: 0; }");
			return sources.map((html) => {
				const template = document.createElement("template");
				template.innerHTML = html;
				const flow = new Fragmenter(template.content, { styles: [sheet] });
				const pages = [...flow].map((el, i) => [flow.fragments[i].constraints.namedPage, el.textContent]);
				flow.destroy();
				return pages;
			});
		}, [flow, `<section>${flow}</section>`]);
		expect(names).toEqual([[["a", "aa"], ["a", ""]], [["a", "aa"], ["a", ""]]]);
	});

	test("stay on their page when only empty boxes come before a forced break", async ({ page }) => {
		const cover = '<div></div><div style="position:absolute">a</div>';
		const pages = await page.evaluate(async (sources) => {
			const { Fragmenter } = await import("/src/index.js");
			return sources.map((html) => {
				const template = document.createElement("template");
				template.innerHTML = html;
				const flow = new Fragmenter(template.content);
				const pages = [...flow].map((el) => el.textContent);
				flow.destroy();
				return pages;
			});
		}, [
			`<main>${cover}<p style="break-before:page">b</p></main>`,
			`<main>${cover}<section><p style="break-before:page">b</p></section></main>`,
			`<main>${cover}<p style="page:b">b</p></main>`,
			`<main><div>${cover}</div><p style="page:b">b</p></main>`,
		]);
		expect(pages).toEqual(Array(4).fill(["a", "b"]));
	});

	test("do not re-trigger a finished sibling's side break while continuing", async ({ page }) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter, PageResolver } = await import("/src/index.js");
			const template = document.createElement("template");
			template.innerHTML = `<div id="x" style="height:50px"></div>
				<div id="a" style="position:absolute;width:50px;height:500px"></div>
				<div id="y" style="break-before:right;height:50px"></div>`;
			const flow = new Fragmenter(template.content, {
				resolver: new PageResolver([], { width: 300, height: 200 }),
			});
			const result = [...flow].map((el, i) => ({
				blank: flow.fragments[i].isBlank,
				ids: [...el.querySelectorAll("[id]")].map((box) => box.id),
			}));
			flow.destroy();
			return result;
		});
		expect(pages).toEqual([
			{ blank: false, ids: ["x", "a"] },
			{ blank: true, ids: [] },
			{ blank: false, ids: ["a~2", "y"] },
			{ blank: false, ids: ["a~3"] },
		]);
	});
});
