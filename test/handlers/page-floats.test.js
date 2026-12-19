import { test, expect } from "../browser-fixture.js";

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
			const beforeLayout = mod.claim({ node: float });
			mod.beforeContentLayout({
				rootNode: root,
				constraintSpace: new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 800,
					fragmentainerBlockSize: 800,
				}),
				breakToken: null,
				layoutChild: () => ({ fragment: { blockSize: 100 } }),
			});
			const res = {
				beforeLayout,
				float: mod.claim({ node: float }),
				nested: mod.claim({ node: nested }),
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
			const match = mod.claim({ node: root.children[0] });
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
			const res = mod.beforeContentLayout({ rootNode: root, constraintSpace: cs, breakToken: null, layoutChild: layoutChildFn });
			container.remove();
			return {
				reservedBlockStart: res?.reservedBlockStart ?? 0,
				reservedBlockEnd: res?.reservedBlockEnd ?? 0,
				hasCompose: typeof res?.compose === "function",
			};
		});
		expect(result.reservedBlockStart).toBe(100);
		expect(result.reservedBlockEnd).toBe(0);
		expect(result.hasCompose).toBe(true);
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
			const res = mod.beforeContentLayout({ rootNode: root, constraintSpace: cs, breakToken: null, layoutChild: layoutChildFn });
			container.remove();
			return {
				reservedBlockStart: res?.reservedBlockStart ?? 0,
				reservedBlockEnd: res?.reservedBlockEnd ?? 0,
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
			const res = mod.beforeContentLayout({ rootNode: root, constraintSpace: cs, breakToken: null, layoutChild: layoutChildFn });
			container.remove();
			return {
				reservedBlockStart: res?.reservedBlockStart ?? 0,
				reservedBlockEnd: res?.reservedBlockEnd ?? 0,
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
			const res = mod.beforeContentLayout({ rootNode: root, constraintSpace: cs, breakToken: null, layoutChild: layoutChildFn });
			container.remove();
			return {
				reservedBlockStart: res?.reservedBlockStart ?? 0,
				reservedBlockEnd: res?.reservedBlockEnd ?? 0,
			};
		});
		expect(result.reservedBlockStart).toBe(0);
		expect(result.reservedBlockEnd).toBe(0);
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
			const { PseudoElements } = await import("/src/handlers/pseudo-elements.js");

			const make = () => {
				const template = document.createElement("template");
				template.innerHTML = "<p>one</p><p>two</p>";
				return new Fragmenter(template.content, { width: 200, height: 50 });
			};
			const a = make();
			const b = make();
			a.next();
			b.next();
			const ia = a.handlers.get(PseudoElements);
			const ib = b.handlers.get(PseudoElements);
			a.destroy();
			const res = {
				bothExist: ia !== null && ib !== null,
				distinct: ia !== ib,
				bStillHas: b.handlers.get(PseudoElements) === ib,
				aCleared: a.handlers.get(PseudoElements) === null,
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
