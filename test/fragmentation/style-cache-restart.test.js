import { test, expect } from "../browser-fixture.js";

// 200 paragraphs at 28px a line pitch fill 10 pages of 600px.
async function paragraphs({ count = 200, css = "p { margin: 0 0 8px; font: 14px/20px serif }" } = {}) {
	const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
	const sheet = new CSSStyleSheet();
	sheet.replaceSync(css);
	const frag = document.createDocumentFragment();
	for (let i = 0; i < count; i++) {
		const p = document.createElement("p");
		p.textContent = "Lorem ipsum dolor sit amet";
		frag.appendChild(p);
	}
	return { Fragmenter, sheet, frag };
}

const restarts = {
	"reflow()": "flow.reflow()",
	"layout(true)": "flow.layout(true); flow.flow()",
};

test.describe("style cache across layout restarts", () => {
	for (const [name, restart] of Object.entries(restarts)) {
		test(`a mid-flow ${name} keeps consulting the cache and sees a style edit`, async ({ page }) => {
			const result = await page.evaluate(async ({ make, restart }) => {
				const { StyleCache } = await import("/src/styles/style-cache.js");
				const { Fragmenter, sheet, frag } = await (0, eval)(`(${make})`)();
				const values = StyleCache.prototype.values;
				let calls = 0;
				StyleCache.prototype.values = function (...args) {
					calls++;
					return values.apply(this, args);
				};
				try {
					const flow = new Fragmenter(frag, { width: 400, height: 600, styles: [sheet] });
					flow.next();
					flow.next();
					sheet.insertRule("p { margin-top: 4px }", sheet.cssRules.length);
					calls = 0;
					new Function("flow", restart)(flow);
					const margins = flow.fragments.at(-1).childFragments.map((f) => f.node.marginBlockStart);
					const pages = flow.fragments.length;
					flow.destroy();
					return { calls, margins, pages };
				} finally {
					StyleCache.prototype.values = values;
				}
			}, { make: paragraphs.toString(), restart });
			expect(result.pages).toBe(10);
			expect(result.calls).toBeGreaterThan(0);
			expect(result.margins.length).toBeGreaterThan(0);
			expect(result.margins.every((margin) => margin === 4)).toBe(true);
		});
	}
});

test.describe("layout(true)", () => {
	test("mid-flow, it restarts layout on a fresh tree", async ({ page }) => {
		const result = await page.evaluate(async (make) => {
			const { Fragmenter, sheet, frag } = await (0, eval)(`(${make})`)();
			const flow = new Fragmenter(frag, { width: 400, height: 600, styles: [sheet] });
			flow.next();
			flow.next();
			const oldRoot = flow.fragments[0].node;
			flow.layout(true);
			const pages = [...flow.flow()].length;
			const fragments = flow.fragments;
			const roots = new Set(fragments.map((f) => f.node));
			flow.destroy();
			return { pages, roots: roots.size, fresh: !roots.has(oldRoot), length: fragments.length };
		}, paragraphs.toString());
		expect(result).toEqual({ pages: 10, roots: 1, fresh: true, length: 10 });
	});

	test("mid-flow, iteration starts again from the first fragmentainer", async ({ page }) => {
		const result = await page.evaluate(async (make) => {
			const { Fragmenter, sheet, frag } = await (0, eval)(`(${make})`)();
			const flow = new Fragmenter(frag, { width: 400, height: 600, styles: [sheet] });
			flow.next();
			flow.next();
			flow.layout(true);
			const elements = [...flow];
			flow.destroy();
			return elements.filter(Boolean).length;
		}, paragraphs.toString());
		expect(result).toBe(10);
	});

	test("after completion, it lays out content added to the released source", async ({ page }) => {
		const result = await page.evaluate(async (make) => {
			const { Fragmenter, sheet, frag } = await (0, eval)(`(${make})`)();
			const flow = new Fragmenter(frag, { width: 400, height: 600, styles: [sheet] });
			const before = [...flow.flow()].length;
			for (let i = 0; i < 20; i++) {
				const p = document.createElement("p");
				p.textContent = "Added";
				flow.contentRoot.appendChild(p);
			}
			flow.layout(true);
			const pages = [...flow.flow()];
			const after = pages.length;
			const last = pages.at(-1).textContent;
			flow.destroy();
			return { before, after, last: last.includes("Added") };
		}, paragraphs.toString());
		expect(result).toEqual({ before: 10, after: 11, last: true });
	});

	test("mid-flow in segmented content, it matches a fresh layout", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("h2 { height: 40px; margin: 0; break-before: page } p { margin: 0; height: 100px }");
			const build = () => {
				const frag = document.createDocumentFragment();
				for (let s = 0; s < 4; s++) {
					const h = document.createElement("h2");
					h.textContent = `Section ${s}`;
					frag.appendChild(h);
					for (let i = 0; i < 8; i++) {
						const p = document.createElement("p");
						p.textContent = `Block ${s}.${i}`;
						frag.appendChild(p);
					}
				}
				return frag;
			};
			const texts = (flow) => [...flow.flow()].map((el) => el.textContent.replace(/\s+/g, " ").trim());

			const fresh = new Fragmenter(build(), { width: 300, height: 400, styles: [sheet] });
			const expected = texts(fresh);
			fresh.destroy();

			const flow = new Fragmenter(build(), { width: 300, height: 400, styles: [sheet] });
			for (let i = 0; i < 4; i++) flow.next();
			const segment = flow.segment;
			flow.layout(true);
			const actual = texts(flow);
			flow.destroy();
			return { segment, expected, actual };
		});
		expect(result.segment).toBeGreaterThan(0);
		expect(result.actual).toEqual(result.expected);
	});
});
