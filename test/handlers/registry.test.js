import { test, expect } from "../browser-fixture.js";

test.describe("createFragments", () => {
	test("no handlers produces same results as before", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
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
			const root = new ElementLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				blockFragmentationType: FRAGMENTATION_PAGE,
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
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class Pushed extends LayoutHandler {}
			const before = new Fragmenter(document.createDocumentFragment(), { width: 100, height: 100 });
			Fragmenter.handlers.push(Pushed);
			const after = new Fragmenter(document.createDocumentFragment(), { width: 100, height: 100 });
			Fragmenter.handlers.splice(Fragmenter.handlers.indexOf(Pushed), 1);

			const res = {
				beforeHas: before.handlers.classes.includes(Pushed),
				afterHas: after.handlers.classes.includes(Pushed),
				catalogRestored: !Fragmenter.handlers.includes(Pushed),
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
			const { LayoutHandler } = await import("/src/handlers/handler.js");
			class Probe extends LayoutHandler {}

			const make = () => {
				const template = document.createElement("template");
				template.innerHTML = "<p>one</p><p>two</p>";
				return new Fragmenter(template.content, { width: 200, height: 50, handlers: [Probe] });
			};
			const a = make();
			const b = make();
			a.next();
			b.next();
			const ia = a.handlers.get(Probe);
			const ib = b.handlers.get(Probe);
			a.destroy();
			const res = {
				bothExist: ia !== null && ib !== null,
				distinct: ia !== ib,
				bStillHas: b.handlers.get(Probe) === ib,
				aCleared: a.handlers.get(Probe) === null,
			};
			b.destroy();
			return res;
		});
		expect(result.bothExist).toBe(true);
		expect(result.distinct).toBe(true);
		expect(result.bStillHas).toBe(true);
		expect(result.aCleared).toBe(true);
	});

	test("accepts pre-constructed instances, attaches context before init, and rebuilds fresh", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { HandlerRegistry } = await import("/src/handlers/registry.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const events = [];
			class Prebuilt extends LayoutHandler {
				#secret = "initial";
				setSecret(value) { this.#secret = value; }
				init({ options }) {
					events.push({ phase: "init", secret: this.#secret, hasContext: this.context !== null, marker: options.marker });
				}
				prepareContent() {
					events.push({ phase: "prepare", secret: this.#secret });
				}
				destroy() {
					events.push({ phase: "destroy", secret: this.#secret });
				}
			}

			const instance = new Prebuilt();
			instance.setSecret("loaded");
			const template = document.createElement("template");
			template.innerHTML = "<p>one</p>";
			const flow = new Fragmenter(template.content, { width: 200, height: 50, marker: "m", handlers: [instance] });
			[...flow];
			const sameInstance = flow.handlers.get(Prebuilt) === instance;
			const hasContext = instance.context !== null;
			flow.reflow(0, { rebuild: true });
			const rebuiltFresh = flow.handlers.get(Prebuilt) !== instance;
			flow.destroy();

			const unused = new Prebuilt();
			unused.setSecret("unused");
			const unusedFlow = new Fragmenter(document.createDocumentFragment(), { width: 200, height: 50, handlers: [unused] });
			unusedFlow.destroy();

			let duplicateError = null;
			try {
				new HandlerRegistry([Prebuilt, new Prebuilt()]);
			} catch (error) {
				duplicateError = error.message;
			}

			return { sameInstance, hasContext, rebuiltFresh, events, duplicateError };
		});
		expect(result.sameInstance).toBe(true);
		expect(result.hasContext).toBe(true);
		expect(result.rebuiltFresh).toBe(true);
		expect(result.duplicateError).toContain("Prebuilt is registered more than once");
		expect(result.events).toEqual([
			{ phase: "init", secret: "loaded", hasContext: true, marker: "m" },
			{ phase: "prepare", secret: "loaded" },
			{ phase: "destroy", secret: "loaded" },
			{ phase: "init", secret: "initial", hasContext: true, marker: "m" },
			{ phase: "prepare", secret: "initial" },
			{ phase: "destroy", secret: "initial" },
			{ phase: "destroy", secret: "unused" },
		]);
	});
});
