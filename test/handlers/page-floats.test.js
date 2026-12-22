import { test, expect } from "../browser-fixture.js";

/**
 * Lay out blocks and page floats on 200x120 pages.
 *
 * @param {import("@playwright/test").Page} page
 * @param {string} html
 * @param {number} [reflowFrom] - Also reflow from this page.
 * @returns {Promise<{ pages: object[], reflowed: object[] }>} Per page, the block
 *   extent `[top, bottom]` of each element with an id.
 */
function placeFloats(page, html, reflowFrom = 0) {
	return page.evaluate(async ({ html, reflowFrom }) => {
		const { Fragmenter } = await import("/src/index.js");
		const { PageFloat } = await import("/src/handlers.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			body { margin: 0; }
			p { height: 30px; margin: 0; overflow: auto; }
			.break { break-before: page; }
			.top, .bottom { --float-reference: page; height: 10px; }
			.bottom { --float: bottom; }
		`);
		const template = document.createElement("template");
		template.innerHTML = html;
		const flow = new Fragmenter(template.content, {
			width: 200, height: 120, styles: [sheet], handlers: [PageFloat],
		});
		const read = (elements) => [...elements].map((element) => {
			document.body.append(element);
			const origin = element.getBoundingClientRect().top;
			const extents = Object.fromEntries([...element.querySelectorAll("[id]")].map((box) => {
				const { top, bottom } = box.getBoundingClientRect();
				return [box.id, [top - origin, bottom - origin]];
			}));
			element.remove();
			return extents;
		});
		const pages = read(flow.flow());
		const reflowed = read(flow.reflow(reflowFrom));
		flow.destroy();
		return { pages, reflowed };
	}, { html, reflowFrom });
}

const blocks = (...ids) => ids.map((id) => `<p id="${id}"></p>`).join("");
const float = (id, height, edge = "top") =>
	`<div id="${id}" class="${edge}" style="height:${height}px"></div>`;

test.describe("PageFloat.claim", () => {
	test("claims only the top-level floats selected for the fragmentainer", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { PageFloat } = await import("/src/handlers/page-float.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:100px;--float:top;--float-reference:page;margin:0;padding:0"></div>
        <section><div style="height:20px;--float-reference:page"></div></section>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);
			const [float, section] = root.children;
			const nested = section.children[0];
			const mod = new PageFloat();
			const beforeLayout = mod.claimChild({ child: float });
			mod.beforeFragmentLayout({
				node: root,
				constraintSpace: new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 800,
					fragmentainerBlockSize: 800,
				}),
				breakToken: null,
			});
			const res = {
				beforeLayout,
				float: mod.claimChild({ child: float }),
				nested: mod.claimChild({ child: nested }),
			};
			container.remove();
			return res;
		});
		expect(result).toEqual({ beforeLayout: false, float: true, nested: false });
	});

	test("returns false for a regular block node", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { PageFloat } = await import("/src/handlers/page-float.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:100px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);
			const mod = new PageFloat();
			const match = mod.claimChild({ child: root.children[0] });
			container.remove();
			return match;
		});
		expect(result).toBe(false);
	});
});

test.describe("PageFloat.layout", () => {
	test("preserves floated elements and maps their descendants back to the source", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const { PageFloat } = await import("/src/handlers.js");
			const template = document.createElement("template");
			template.innerHTML = `
				<h1 class="title" style="--float-reference:page; --float:top">A <em>title</em></h1>
				<p>Body</p>
				<footer style="--float-reference:page; --float:bottom">Footer</footer>
			`;
			const [heading, , footer] = template.content.children;
			Fragmenter.handlers.push(PageFloat);
			const flow = new Fragmenter(template.content);
			Fragmenter.handlers.pop();

			const [container] = flow;
			const { cloneMap } = flow.fragments[0].node.context;
			const top = container.querySelector("h1.title");
			const bottom = container.querySelector("footer");
			const result = {
				insetBlockStart: top?.parentElement.style.insetBlockStart,
				insetBlockEnd: bottom?.parentElement.style.insetBlockEnd,
				title: top?.textContent,
				headingMapped: cloneMap.get(top) === heading,
				emphasisMapped: cloneMap.get(top?.querySelector("em")) === heading.querySelector("em"),
				footerMapped: cloneMap.get(bottom) === footer,
			};
			flow.destroy();
			return result;
		});
		expect(result).toEqual({
			insetBlockStart: "0px",
			insetBlockEnd: "0px",
			title: "A title",
			headingMapped: true,
			emphasisMapped: true,
			footerMapped: true,
		});
	});

	test("reserves block-start space for a top float", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");
			const { PageFloat } = await import("/src/handlers/page-float.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:100px;--float:top;--float-reference:page;margin:0;padding:0"></div>
        <div style="height:300px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});

			const layoutChildFn = (child) => {
				return { fragment: { blockSize: child.blockSize, childFragments: [] } };
			};

			const mod = new PageFloat();
			mod.beforeFragmentLayout({ node: root, constraintSpace: cs, breakToken: null, layoutChild: layoutChildFn });
			const res = mod.afterFragmentLayout({
				fragment: { blockSize: 300 },
				claims: root.children
					.filter((child) => mod.claimChild({ child }))
					.map((child) => ({ child, constraintSpace: cs })),
				constraintSpace: cs,
				layoutChild: layoutChildFn,
			});
			container.remove();
			return {
				reservedBlockStart: res?.reserved?.blockStart ?? 0,
				reservedBlockEnd: res?.reserved?.blockEnd ?? 0,
				hasData: res?.data != null,
			};
		});
		expect(result.reservedBlockStart).toBe(100);
		expect(result.reservedBlockEnd).toBe(0);
		expect(result.hasData).toBe(true);
	});

	test("reserves block-end space for a bottom float", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");
			const { PageFloat } = await import("/src/handlers/page-float.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:150px;--float:bottom;--float-reference:page;margin:0;padding:0"></div>
        <div style="height:300px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});

			const layoutChildFn = (child) => {
				return { fragment: { blockSize: child.blockSize, childFragments: [] } };
			};

			const mod = new PageFloat();
			mod.beforeFragmentLayout({ node: root, constraintSpace: cs, breakToken: null, layoutChild: layoutChildFn });
			const res = mod.afterFragmentLayout({
				fragment: { blockSize: 300 },
				claims: root.children
					.filter((child) => mod.claimChild({ child }))
					.map((child) => ({ child, constraintSpace: cs })),
				constraintSpace: cs,
				layoutChild: layoutChildFn,
			});
			container.remove();
			return {
				reservedBlockStart: res?.reserved?.blockStart ?? 0,
				reservedBlockEnd: res?.reserved?.blockEnd ?? 0,
			};
		});
		expect(result.reservedBlockStart).toBe(0);
		expect(result.reservedBlockEnd).toBe(150);
	});

	test("reserves space for both top and bottom floats", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");
			const { PageFloat } = await import("/src/handlers/page-float.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:50px;--float:top;--float-reference:page;margin:0;padding:0"></div>
        <div style="height:75px;--float:bottom;--float-reference:page;margin:0;padding:0"></div>
        <div style="height:300px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});

			const layoutChildFn = (child) => {
				return { fragment: { blockSize: child.blockSize, childFragments: [] } };
			};

			const mod = new PageFloat();
			mod.beforeFragmentLayout({ node: root, constraintSpace: cs, breakToken: null, layoutChild: layoutChildFn });
			const res = mod.afterFragmentLayout({
				fragment: { blockSize: 300 },
				claims: root.children
					.filter((child) => mod.claimChild({ child }))
					.map((child) => ({ child, constraintSpace: cs })),
				constraintSpace: cs,
				layoutChild: layoutChildFn,
			});
			container.remove();
			return {
				reservedBlockStart: res?.reserved?.blockStart ?? 0,
				reservedBlockEnd: res?.reserved?.blockEnd ?? 0,
			};
		});
		expect(result.reservedBlockStart).toBe(50);
		expect(result.reservedBlockEnd).toBe(75);
	});

	test("returns zero reservations when no floats present", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");
			const { PageFloat } = await import("/src/handlers/page-float.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:300px;margin:0;padding:0"></div>
        <div style="height:200px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});

			const layoutChildFn = (child) => {
				return { fragment: { blockSize: child.blockSize, childFragments: [] } };
			};

			const mod = new PageFloat();
			mod.beforeFragmentLayout({ node: root, constraintSpace: cs, breakToken: null, layoutChild: layoutChildFn });
			const res = mod.afterFragmentLayout({
				fragment: { blockSize: 300 },
				claims: root.children
					.filter((child) => mod.claimChild({ child }))
					.map((child) => ({ child, constraintSpace: cs })),
				constraintSpace: cs,
				layoutChild: layoutChildFn,
			});
			container.remove();
			return {
				reservedBlockStart: res?.reserved?.blockStart ?? 0,
				reservedBlockEnd: res?.reserved?.blockEnd ?? 0,
			};
		});
		expect(result.reservedBlockStart).toBe(0);
		expect(result.reservedBlockEnd).toBe(0);
	});
});

test.describe("PageFloat placement", () => {
	test("stacks floats from their edge in source order, clear of the content", async ({ page }) => {
		const { pages } = await placeFloats(
			page,
			float("t1", 10) + blocks("a") + float("t2", 20) + float("e1", 10, "bottom") +
				float("e2", 20, "bottom") + blocks("b", "c"),
		);
		expect(pages).toEqual([
			{ a: [30, 60], b: [60, 90], t1: [0, 10], t2: [10, 30], e1: [110, 120], e2: [90, 110] },
			{ c: [0, 30] },
		]);
	});

	test("defers a float that does not fit, with the later ones, and fills the page with content", async ({ page }) => {
		const { pages, reflowed } = await placeFloats(
			page,
			blocks("a", "b") + float("f1", 70) + float("f2", 10) + blocks("c", "d", "e", "f"),
			1,
		);
		expect(pages).toEqual([
			{ a: [0, 30], b: [30, 60], c: [60, 90], d: [90, 120] },
			{ f1: [0, 70], f2: [70, 80], e: [80, 110] },
			{ f: [0, 30] },
		]);
		expect(reflowed).toEqual(pages.slice(1));
	});

	test("places a float that fits exactly and adds a page for one after the last content", async ({ page }) => {
		const exact = await placeFloats(page, blocks("a", "b", "c") + float("f", 30));
		expect(exact.pages).toEqual([{ f: [0, 30], a: [30, 60], b: [60, 90], c: [90, 120] }]);

		const deferred = await placeFloats(page, blocks("a", "b", "c") + float("f", 40));
		expect(deferred.pages).toEqual([
			{ a: [0, 30], b: [30, 60], c: [60, 90] },
			{ f: [0, 40] },
		]);
	});

	test("gives each float taller than the page its own page and keeps the content", async ({ page }) => {
		const tall = Array.from({ length: 6 }, (_, i) => float(`f${i}`, 200));
		const { pages } = await placeFloats(page, blocks("a") + tall.join("") + blocks("b", "c", "d", "e"));
		expect(pages.map((extents) => Object.keys(extents))).toEqual([
			["a", "b", "c", "d"],
			...tall.map((_, i) => [`f${i}`]),
			["e"],
		]);
	});

	test("places each float once across forced breaks", async ({ page }) => {
		const { pages } = await placeFloats(
			page,
			`${blocks("a")}${float("f1", 100)}<p id="b" class="break"></p>${float("f2", 10)}
			<div id="f3" class="top break"></div>${blocks("c")}`,
		);
		expect(pages).toEqual([
			{ a: [0, 30] },
			{ f1: [0, 100] },
			{ f2: [0, 10], b: [10, 40] },
			{ f3: [0, 10], c: [10, 40] },
		]);
	});

	test("lays out only the invalidated page again", async ({ page }) => {
		const laidOut = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			const { PageFloat } = await import("/src/handlers.js");
			const pages = [];
			class Invalidate extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) this.context.registerLayoutPass(2);
				}
				beforeFragmentLayout({ node }) {
					pages.at(-1).push(node);
				}
				afterPass({ pass, fragments }) {
					if (pass > 0) return null;
					pages.push([]);
					return { invalidate: [fragments[3].childFragments[0].node.element] };
				}
			}
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				body { margin: 0; --test-layout-pass: 1; }
				p { height: 60px; margin: 0; }
				i { position: fixed; }
				.float { --float-reference: page; height: 60px; }
			`);
			const template = document.createElement("template");
			template.innerHTML = `<div class="float"></div><i>fixed</i>${"<p></p>".repeat(19)}`;
			pages.push([]);
			const flow = new Fragmenter(template.content, {
				width: 200, height: 120, styles: [sheet], handlers: [PageFloat, Invalidate],
			});
			flow.flow();
			flow.destroy();
			return pages.map((nodes) => nodes.length);
		});
		expect(laidOut).toEqual([10, 1]);
	});
});

test.describe("page floats integration with createFragments", () => {
	test("top float reduces available space for content", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { PageFloat } = await import("/src/handlers/page-float.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:100px;--float:top;--float-reference:page;margin:0;padding:0"></div>
        <div style="height:700px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});

			// Without the handler the float stays in normal flow: 100 + 700 = 800.
			const noModFragments = createFragments(new DOMLayoutNode(container.firstElementChild), cs);

			// With it the float is pulled out and reserves 100, leaving 700.
			Fragmenter.handlers.push(PageFloat);
			const fragments = createFragments(new DOMLayoutNode(container.firstElementChild), cs);
			Fragmenter.handlers.splice(Fragmenter.handlers.indexOf(PageFloat), 1);

			container.remove();
			return {
				noModLen: noModFragments.length,
				noModBlockSize: noModFragments[0].blockSize,
				len: fragments.length,
				blockSize: fragments[0].blockSize,
			};
		});
		expect(result.noModLen).toBe(1);
		expect(result.noModBlockSize).toBe(800);
		expect(result.len).toBe(1);
		expect(result.blockSize).toBe(700);
	});

	test("float causes content to overflow into second page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { PageFloat } = await import("/src/handlers/page-float.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:200px;--float:top;--float-reference:page;margin:0;padding:0"></div>
        <div style="height:700px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});

			Fragmenter.handlers.push(PageFloat);
			const fragments = createFragments(new DOMLayoutNode(container.firstElementChild), cs);
			Fragmenter.handlers.splice(Fragmenter.handlers.indexOf(PageFloat), 1);

			container.remove();
			return { len: fragments.length };
		});
		expect(result.len).toBe(2);
	});

	test("no handlers produces same results as before", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:300px;margin:0;padding:0"></div>
        <div style="height:300px;margin:0;padding:0"></div>
        <div style="height:300px;margin:0;padding:0"></div>
        <div style="height:300px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});
			const fragments = createFragments(root, cs);

			container.remove();
			return { len: fragments.length };
		});
		expect(result.len).toBe(2);
	});
});

test.describe("Fragmenter.handlers catalog", () => {
	test("a pushed handler is instantiated by flows constructed afterwards only", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { PageFloat } = await import("/src/handlers/page-float.js");

			const before = new Fragmenter(document.createDocumentFragment(), { width: 100, height: 100 });
			Fragmenter.handlers.push(PageFloat);
			const after = new Fragmenter(document.createDocumentFragment(), { width: 100, height: 100 });
			Fragmenter.handlers.splice(Fragmenter.handlers.indexOf(PageFloat), 1);

			const res = {
				beforeHas: before.handlers.classes.includes(PageFloat),
				afterHas: after.handlers.classes.includes(PageFloat),
				catalogRestored: !Fragmenter.handlers.includes(PageFloat),
			};
			before.destroy();
			after.destroy();
			return res;
		});
		expect(result.beforeHas).toBe(false);
		expect(result.afterHas).toBe(true);
		expect(result.catalogRestored).toBe(true);
	});

	test("runs every registered class in order and matches get() exactly", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { HandlerRegistry } = await import("/src/handlers/registry.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const calls = [];
			class A extends LayoutHandler {
				prepareContent() {
					calls.push(this.constructor.name);
				}
			}
			class B extends A {}
			class C extends A {}

			const both = new HandlerRegistry([A, B]);
			both.prepareContent({ content: document.createDocumentFragment() });
			const replaced = new HandlerRegistry([C]);
			replaced.prepareContent({ content: document.createDocumentFragment() });

			const rejects = (classes) => {
				try {
					new HandlerRegistry(classes);
					return null;
				} catch (error) {
					return error.message;
				}
			};
			return {
				calls,
				getParent: both.get(A)?.constructor.name,
				getChild: both.get(B)?.constructor.name,
				getAbsent: replaced.get(A),
				duplicate: rejects([A, B, A]),
				invalid: rejects([A, class NotAHandler {}]),
			};
		});
		expect(result.calls).toEqual(["A", "B", "C"]);
		expect(result.getParent).toBe("A");
		expect(result.getChild).toBe("B");
		expect(result.getAbsent).toBeNull();
		expect(result.duplicate).toContain("A is registered more than once");
		expect(result.invalid).toContain("extends LayoutHandler");
	});

	test("constructs handlers with the flow context before init and isolates flows", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const seen = [];
			class Probe extends LayoutHandler {
				fieldContext = this.context;
				init({ options }) {
					seen.push({ handler: this, options, fieldContext: this.fieldContext });
				}
			}
			class Explicit extends Probe {
				constructor(context) {
					super(context);
				}
			}
			const saved = [...Fragmenter.handlers];
			Fragmenter.handlers.push(Probe, Explicit);
			const make = () => {
				const template = document.createElement("template");
				template.innerHTML = "<p>one</p>";
				return new Fragmenter(template.content, { width: 200, height: 50, marker: "x" });
			};
			const a = make();
			const b = make();
			[...a];
			[...b];
			const firstA = a.handlers.get(Probe);
			a.reflow(0, { rebuild: true });
			const rebuiltA = a.handlers.get(Probe);
			Fragmenter.handlers.splice(0, Fragmenter.handlers.length, ...saved);
			const res = {
				fieldsSawContext: seen.every(({ handler, fieldContext }) => fieldContext === handler.context && fieldContext !== null),
				optionsPassed: seen.every(({ options }) => options.marker === "x"),
				explicitForwards: a.handlers.get(Explicit).context === firstA.context,
				isolated: a.handlers.get(Probe).context !== b.handlers.get(Probe).context,
				rebuiltFresh: rebuiltA !== firstA,
				rebuiltSameContext: rebuiltA.context === firstA.context,
			};
			a.destroy();
			b.destroy();
			return res;
		});
		expect(result).toEqual({
			fieldsSawContext: true,
			optionsPassed: true,
			explicitForwards: true,
			isolated: true,
			rebuiltFresh: true,
			rebuiltSameContext: true,
		});
	});

	test("two flows get distinct handler instances and destroying one leaves the other intact", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { RepeatedTableHeader } = await import("/src/handlers/repeated-header.js");

			const make = () => {
				const template = document.createElement("template");
				template.innerHTML = "<p>one</p><p>two</p>";
				return new Fragmenter(template.content, { width: 200, height: 50 });
			};
			const a = make();
			const b = make();
			a.next();
			b.next();
			const ia = a.handlers.get(RepeatedTableHeader);
			const ib = b.handlers.get(RepeatedTableHeader);
			a.destroy();
			const res = {
				bothExist: ia !== null && ib !== null,
				distinct: ia !== ib,
				bStillHas: b.handlers.get(RepeatedTableHeader) === ib,
				aCleared: a.handlers.get(RepeatedTableHeader) === null,
			};
			b.destroy();
			return res;
		});
		expect(result.bothExist).toBe(true);
		expect(result.distinct).toBe(true);
		expect(result.bStillHas).toBe(true);
		expect(result.aCleared).toBe(true);
	});
});
