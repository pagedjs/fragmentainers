import { test, expect } from "../browser-fixture.js";

// `shadows` maps a selector to the markup of an open shadow root attached to
// the first match before measuring.
async function measure(page, html, css, { select = "p", shadows = {} } = {}) {
	return page.evaluate(async ({ html, css, select, shadows }) => {
		const { Measurer } = await import("/src/measurement/measure.js");
		const { FlowContext } = await import("/src/fragmentation/flow-context.js");
		const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(css);
		const template = document.createElement("template");
		template.innerHTML = html;
		for (const [selector, markup] of Object.entries(shadows)) {
			template.content.querySelector(selector).attachShadow({ mode: "open" }).innerHTML = markup;
		}
		const context = new FlowContext();
		const measurer = new Measurer(template.content, [sheet], context);
		const root = measurer.setup();
		const reads = {};
		const prototype = window.StylePropertyMapReadOnly.prototype;
		const get = prototype.get;
		prototype.get = function (name) {
			reads[name] = (reads[name] ?? 0) + 1;
			return get.call(this, name);
		};
		try {
			const nodes = Array.from(root.querySelectorAll(select), (element) => {
				const node = new DOMLayoutNode(element);
				node.context = context;
				return node;
			});
			const boxes = nodes.map((node) => [
				node.marginBlockStart,
				node.blockSizeLimits().min,
				node.columnCount,
				node.blockSize,
			]);
			const styles = nodes.map((node) => [node.isFloating, node.position, node.breakBefore]);
			return { boxes, styles, reads };
		} finally {
			prototype.get = get;
			measurer.release();
		}
	}, { html, css, select, shadows });
}

test("matching siblings share computed styles and keep individual geometry", async ({ page }) => {
	const { boxes, reads } = await measure(page,
		"<p>A</p><p>B<br>C</p>",
		"p { margin: 4px; line-height: 20px; width: 200px; }",
	);
	expect(boxes).toEqual([[4, 0, null, 20], [4, 0, null, 40]]);
	expect(reads["margin-block-start"]).toBe(1);
	expect(reads["block-size"]).toBe(1);
	expect(reads["column-count"]).toBeUndefined();
	expect(reads["min-block-size"]).toBeUndefined();
});

test("class, sibling stamps, inline style and inheritance separate styles", async ({ page }) => {
	const { boxes } = await measure(page,
		`<section><p></p><p></p><p class="large"></p><p style="columns: 2"></p></section>
		<section class="small"><p></p></section>`,
		`section { font-size: 12px } .small { font-size: 8px }
		p { margin: 1em } p + p { min-height: 10px } p.large { margin: 2em }`,
	);
	expect(boxes).toEqual([
		[12, 0, null, 0], [12, 10, null, 10], [24, 10, null, 10],
		[12, 10, 2, 10], [8, 0, null, 0],
	]);
});

test("relational selectors can distinguish otherwise identical siblings", async ({ page }) => {
	const { boxes } = await measure(page,
		"<p></p><p><span></span></p>",
		"p { margin: 0 } @media all { p:has(span) { margin: 5px; columns: 3; min-height: 20px } }",
	);
	expect(boxes).toEqual([[0, 0, null, 0], [5, 20, 3, 20]]);
});

test("embedded styles participate in measurement", async ({ page }) => {
	const { boxes } = await measure(page,
		"<style>p:empty { columns: 2; min-height: 30px }</style><p>A</p><p></p>",
		"p { margin: 0; line-height: 20px; width: 200px }",
	);
	expect(boxes).toEqual([[0, 0, null, 20], [0, 30, 2, 30]]);
});

test("reflow reads changed declarations after a shared snapshot", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("p { margin: 0 }");
		const template = document.createElement("template");
		template.innerHTML = "<p>A</p><p>B</p>";
		const flow = new Fragmenter(template.content, { width: 200, height: 300, styles: [sheet] });
		flow.flow();
		const sizes = () => flow.fragments[0].node.children.map(node => [
			node.marginBlockStart, node.blockSizeLimits().min,
		]);
		const before = sizes();
		sheet.insertRule("p:last-child { margin-top: 4px; min-height: 60px }");
		flow.reflow();
		const after = sizes();
		flow.destroy();
		return { before, after };
	});
	expect(result.before).toEqual([[0, 0], [0, 0]]);
	expect(result.after).toEqual([[0, 0], [4, 60]]);
});

test("a shadow host and a slotted child read the styles their shadow trees give them", async ({ page }) => {
	const host = await measure(page,
		"<p>A</p><p>B</p>",
		"p { margin: 0 }",
		{ shadows: { p: "<style>:host { float: left; position: relative; min-height: 50px; break-before: page }</style><slot></slot>" } },
	);
	expect(host.boxes.map((box) => box[1])).toEqual([50, 0]);
	expect(host.styles).toEqual([[true, "relative", "page"], [false, "static", "auto"]]);

	const slotted = await measure(page,
		"<div><p>A</p><p>B</p></div>",
		"p { margin: 0 }",
		{ shadows: { div: "<style>::slotted(p:first-child) { float: left; min-height: 30px }</style><slot></slot>" } },
	);
	expect(slotted.boxes.map((box) => box[1])).toEqual([30, 0]);
	expect(slotted.styles.map((style) => style[0])).toEqual([true, false]);
	expect(slotted.reads["margin-block-start"]).toBe(2);
});

test("siblings matched by a rewritten sibling selector share one record", async ({ page }) => {
	const { boxes, reads } = await measure(page,
		"<p></p><p></p><p></p>",
		"p { margin: 3px } p + p { margin-top: 7px }",
	);
	expect(boxes.map((box) => box[0])).toEqual([3, 7, 7]);
	expect(reads["margin-block-start"]).toBe(2);
});

test("an unreferenced id keeps defaults and sharing", async ({ page }) => {
	const { boxes, reads } = await measure(page,
		"<p id=\"a\" title=\"t\" role=\"note\" aria-label=\"l\" data-x=\"1\"></p><p id=\"b\"></p>",
		"p { margin: 2px }",
	);
	expect(boxes).toEqual([[2, 0, null, 0], [2, 0, null, 0]]);
	expect(reads["margin-block-start"]).toBe(1);
	expect(reads["column-count"]).toBeUndefined();
});

test("a referenced id keeps defaults but not sharing", async ({ page }) => {
	const html = "<p id=\"a\"></p><p id=\"b\"></p>";
	for (const css of [
		"p { margin: 2px } #b { margin-top: 5px }",
		"p { margin: 2px } [id=\"b\"] { margin-top: 5px }",
		"p { margin: 2px } @media all { p[ID$=b] { margin-top: 5px } }",
		"p { margin: 2px } p + #b { margin-top: 5px }",
	]) {
		const { boxes, reads } = await measure(page, html, css);
		expect(boxes.map((box) => box[0]), css).toEqual([2, 5]);
		expect(reads["margin-block-start"], css).toBe(2);
		expect(reads["column-count"], css).toBeUndefined();
	}
	const { reads } = await measure(page, html, "p { margin: 2px; --label: attr(id) }");
	expect(reads["margin-block-start"]).toBe(2);
});

test("inline styles and presentational attributes read live values", async ({ page }) => {
	const inline = await measure(page,
		"<p style=\"float: left\"></p><p hidden></p><p></p>",
		"p { margin: 0 }",
	);
	expect(inline.styles.map((style) => style[0])).toEqual([true, false, false]);
	expect(inline.reads["margin-block-start"]).toBe(3);

	const popover = await measure(page,
		"<div popover></div><div></div>",
		"div { display: block; margin: 0 }",
		{ select: "div" },
	);
	expect(popover.styles.map((style) => style[1])).toEqual(["fixed", "static"]);
});

test("records are kept per parent", async ({ page }) => {
	const { boxes, reads } = await measure(page,
		"<ul><li><p></p></li><li class=\"small\"><p></p></li><li><p></p></li></ul>",
		"ul, li { margin: 0; padding: 0 } li { font-size: 10px } li.small { font-size: 20px } p { margin: 1em }",
		{ select: "li, p" },
	);
	expect(boxes.map((box) => box[0])).toEqual([0, 10, 0, 20, 0, 10]);
	// The first and last li share; each p has its own parent.
	expect(reads["margin-block-start"]).toBe(5);
});

test("equal siblings share when they are not adjacent", async ({ page }) => {
	const { boxes, reads } = await measure(page,
		"<div></div><p></p><div></div><p></p>",
		"div { margin: 3px } p { margin: 5px }",
		{ select: "div, p" },
	);
	expect(boxes.map((box) => box[0])).toEqual([3, 5, 3, 5]);
	expect(reads["margin-block-start"]).toBe(2);
});
