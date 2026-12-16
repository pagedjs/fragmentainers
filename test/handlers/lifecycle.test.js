import { test, expect } from "../browser-fixture.js";

test.describe("Handler reservations and compose callbacks", () => {
	test("treats omitted and null reservations as zero", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class Omitted extends LayoutHandler {
				beforeContentLayout() {
					return { compose() {} };
				}
				afterContentLayout() {
					return { reservedBlockEnd: null };
				}
			}
			class Partial extends LayoutHandler {
				beforeContentLayout() {
					return { reservedBlockStart: 20 };
				}
			}
			const original = Fragmenter.handlers;
			Fragmenter.handlers = [...original, Omitted, Partial];
			try {
				const template = document.createElement("template");
				template.innerHTML = "<div style=\"height:100px;margin:0\"></div>";
				const flow = new Fragmenter(template.content, { width: 300, height: 100 });
				const fragments = flow.flow().fragments;
				flow.destroy();
				return fragments.map((fragment) => fragment.blockSize);
			} finally {
				Fragmenter.handlers = original;
			}
		});
		expect(result).toEqual([80, 20]);
	});

	test("rejects negative and non-finite amounts naming handler, hook and field", async ({ page }) => {
		const messages = await page.evaluate(async () => {
			const { HandlerRegistry } = await import("/src/handlers/registry.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class Negative extends LayoutHandler {
				beforeContentLayout() {
					return { reservedBlockEnd: -1 };
				}
			}
			class Infinite extends LayoutHandler {
				afterContentLayout() {
					return { reservedBlockEnd: Infinity };
				}
			}
			const errorOf = (fn) => {
				try {
					fn();
					return null;
				} catch (error) {
					return `${error.name}: ${error.message}`;
				}
			};
			return [
				errorOf(() => new HandlerRegistry([Negative]).beforeContentLayout({})),
				errorOf(() => new HandlerRegistry([Infinite]).afterContentLayout({})),
			];
		});
		expect(messages[0]).toBe("RangeError: Negative.beforeContentLayout() returned an invalid reservedBlockEnd: -1");
		expect(messages[1]).toBe(
			"RangeError: Infinite.afterContentLayout() returned an invalid reservedBlockEnd: Infinity",
		);
	});

	test("runs initial, accepted adjustment, then afterCompose callbacks and discards retries", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const calls = [];
			let attempt = 0;
			class First extends LayoutHandler {
				beforeContentLayout() {
					return {
						compose: ({ element, fragment, contentStyles }) =>
							calls.push({
								name: "first-initial",
								index: element.fragmentIndex,
								hasFragment: fragment.blockSize >= 0,
								hasStyles: Array.isArray(contentStyles?.sheets),
							}),
					};
				}
				afterContentLayout() {
					const current = attempt++;
					return {
						reservedBlockEnd: 10,
						compose: () => calls.push({ name: "first-adjust", attempt: current }),
					};
				}
				afterCompose() {
					calls.push({ name: "first-after" });
				}
			}
			class Second extends LayoutHandler {
				beforeContentLayout() {
					return { compose: () => calls.push({ name: "second-initial" }) };
				}
				afterCompose() {
					calls.push({ name: "second-after" });
				}
			}
			const original = Fragmenter.handlers;
			Fragmenter.handlers = [...original, First, Second];
			try {
				const template = document.createElement("template");
				template.innerHTML = "<div style=\"height:40px;margin:0\"></div>";
				const flow = new Fragmenter(template.content, { width: 300, height: 100 });
				const elements = [...flow];
				flow.destroy();
				return { calls, pages: elements.length };
			} finally {
				Fragmenter.handlers = original;
			}
		});
		expect(result.pages).toBe(1);
		expect(result.calls).toEqual([
			{ name: "first-initial", index: 0, hasFragment: true, hasStyles: true },
			{ name: "second-initial" },
			{ name: "first-adjust", attempt: 1 },
			{ name: "first-after" },
			{ name: "second-after" },
		]);
	});
});

test.describe("Source restoration", () => {
	test("restores built-in preparation and keeps author values", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");

			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				.note::before { content: "N "; }
				li:nth-child(2) { color: red; }
				.fixed { position: fixed; top: 0; }
			`);
			const template = document.createElement("template");
			template.innerHTML = `<header class="fixed" data-frag-persistent="">H</header>
				<p class="note">One</p>
				<ul><li>a</li><li data-ref="author">b</li></ul>`;
			const content = template.content;
			const before = [...content.children].map((el) => el.outerHTML).join("");
			const flow = new Fragmenter(content, { styles: [sheet] });
			[...flow];
			const prepared = flow.contentRoot.querySelectorAll("frag-pseudo").length;
			flow.destroy();
			const restored = flow.contentRoot;
			return {
				prepared,
				same: [...restored.children].map((el) => el.outerHTML).join("") === before,
				pseudos: restored.querySelectorAll("frag-pseudo, [data-frag-resolved-before]").length,
				persistent: restored.querySelector("header").getAttribute("data-frag-persistent"),
			};
		});
		expect(result.prepared).toBe(1);
		expect(result.pseudos).toBe(0);
		expect(result.persistent).toBe("");
		expect(result.same).toBe(true);
	});

	test("restores once in reverse order before a rebuild and at destruction", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const calls = [];
			let instance = 0;
			class Probe extends LayoutHandler {
				id = ++instance;
				prepareContent() {
					calls.push(`${this.constructor.name}.prepare#${this.id}`);
				}
				restoreContent({ content }) {
					calls.push(`${this.constructor.name}.restore#${this.id}:${content.nodeType}`);
				}
				destroy() {
					calls.push(`${this.constructor.name}.destroy#${this.id}`);
				}
			}
			class Later extends Probe {}
			const original = Fragmenter.handlers;
			Fragmenter.handlers = [...original, Probe, Later];
			try {
				const template = document.createElement("template");
				template.innerHTML = "<p>One</p>";
				const flow = new Fragmenter(template.content, { width: 300, height: 100 });
				[...flow];
				calls.push("reflow");
				flow.reflow(0, { rebuild: true });
				calls.push("destroy");
				flow.destroy();
				flow.destroy();
				return calls;
			} finally {
				Fragmenter.handlers = original;
			}
		});
		expect(result).toEqual([
			"Probe.prepare#1",
			"Later.prepare#2",
			"reflow",
			"Later.restore#2:11",
			"Probe.restore#1:11",
			"Probe.destroy#1",
			"Later.destroy#2",
			"Probe.prepare#3",
			"Later.prepare#4",
			"destroy",
			"Later.restore#4:11",
			"Probe.restore#3:11",
			"Probe.destroy#3",
			"Later.destroy#4",
		]);
	});
});

test.describe("Measurement release", () => {
	test("releases once per attachment across completion, early exit, rebuild and destruction", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			let releases = 0;
			class Probe extends LayoutHandler {
				releaseMeasurement() {
					releases++;
				}
			}
			const original = Fragmenter.handlers;
			Fragmenter.handlers = [...original, Probe];
			try {
				const make = () => {
					const template = document.createElement("template");
					template.innerHTML = "<div style=\"height:250px;margin:0\"></div>";
					return new Fragmenter(template.content, { width: 300, height: 100 });
				};
				const counts = {};

				const complete = make();
				[...complete];
				complete.releaseMeasurer();
				counts.completion = releases;

				releases = 0;
				const early = make();
				for (const element of early) {
					if (element) break;
				}
				early.releaseMeasurer();
				counts.earlyExit = releases;

				releases = 0;
				early.reflow(0);
				counts.reflow = releases;
				early.reflow(0, { rebuild: true });
				counts.rebuild = releases;
				early.destroy();
				counts.destroyAfterRelease = releases;

				releases = 0;
				const attached = make();
				attached.next();
				attached.destroy();
				counts.destroyAttached = releases;

				complete.destroy();
				return counts;
			} finally {
				Fragmenter.handlers = original;
			}
		});
		expect(result).toEqual({
			completion: 1,
			earlyExit: 1,
			reflow: 1,
			rebuild: 2,
			destroyAfterRelease: 2,
			destroyAttached: 1,
		});
	});
});

test.describe("afterLayout", () => {
	test("fires before the last streamed page and once per completion cycle", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const events = [];
			class Probe extends LayoutHandler {
				prepareContent({ content }) {
					this.target = content.querySelector("#target");
				}
				afterLayout({ fragments, locate }) {
					events.push(`layout:${fragments.length}:${locate(this.target).map(({ index }) => index)}`);
				}
				afterCompose({ element }) {
					events.push(`compose:${element.fragmentIndex}`);
				}
			}
			const original = Fragmenter.handlers;
			Fragmenter.handlers = [...original, Probe];
			try {
				const template = document.createElement("template");
				template.innerHTML = `<div style="height:100px;margin:0"></div>
					<div id="target" style="height:100px;margin:0"></div>
					<div style="height:50px;margin:0"></div>`;
				const flow = new Fragmenter(template.content, { width: 300, height: 100 });
				[...flow];
				events.push("flow");
				[...flow.flow({ start: 1 })];
				events.push("reflow");
				[...flow.reflow(1)];
				flow.destroy();
				return events;
			} finally {
				Fragmenter.handlers = original;
			}
		});
		expect(result).toEqual([
			"compose:0",
			"compose:1",
			"layout:3:1",
			"compose:2",
			"flow",
			"compose:1",
			"compose:2",
			"reflow",
			"layout:3:1",
			"compose:1",
			"compose:2",
		]);
	});

	test("does not fire on early exit or failed settlement", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			let completions = 0;
			class Probe extends LayoutHandler {
				afterLayout() {
					completions++;
				}
			}
			class Unsettled extends LayoutHandler {
				prepareContent({ content }) {
					this.target = content.firstElementChild;
					this.context.registerLayoutPass(1);
				}
				afterLayoutPass() {
					return { invalidate: [this.target] };
				}
			}
			const original = Fragmenter.handlers;
			const make = () => {
				const template = document.createElement("template");
				template.innerHTML = "<div style=\"height:250px;margin:0\"></div>";
				return new Fragmenter(template.content, { width: 300, height: 100 });
			};
			try {
				Fragmenter.handlers = [...original, Probe];
				const early = make();
				early.next();
				early.return();
				early.destroy();

				Fragmenter.handlers = [...original, Probe, Unsettled];
				const failing = make();
				let error = null;
				try {
					failing.flow();
				} catch (e) {
					error = e.name;
				}
				failing.destroy();
				return { completions, error };
			} finally {
				Fragmenter.handlers = original;
			}
		});
		expect(result).toEqual({ completions: 0, error: "LayoutPassLimitError" });
	});
});

test.describe("beforeComposition locate", () => {
	test("finds retained-prefix fragments with absolute indexes on reflow", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const lookups = [];
			class Probe extends LayoutHandler {
				prepareContent({ content }) {
					this.target = content.querySelector("#target");
				}
				beforeComposition({ fromIndex, locate }) {
					lookups.push({ fromIndex, at: locate(this.target).map(({ index }) => index) });
				}
			}
			const original = Fragmenter.handlers;
			Fragmenter.handlers = [...original, Probe];
			try {
				const template = document.createElement("template");
				template.innerHTML = `<div id="target" style="height:100px;margin:0"></div>
					<div style="height:100px;margin:0"></div>
					<div style="height:100px;margin:0"></div>`;
				const flow = new Fragmenter(template.content, { width: 300, height: 100 });
				[...flow];
				[...flow.reflow(2)];
				flow.destroy();
				return lookups;
			} finally {
				Fragmenter.handlers = original;
			}
		});
		// Streaming composes page 0 before the target's later pages exist; the
		// lookup reads the live list, so the target's own page is found.
		expect(result).toEqual([
			{ fromIndex: 0, at: [0] },
			{ fromIndex: 2, at: [0] },
		]);
	});
});

test.describe("Layout pass limits", () => {
	test("asks only invalidating handlers and throws for the ones that do not accept", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const asked = [];
			class Invalidating extends LayoutHandler {
				prepareContent({ content }) {
					this.target = content.firstElementChild;
					this.context.registerLayoutPass(1);
				}
				afterLayoutPass() {
					return { invalidate: [this.target] };
				}
				onPassLimit() {
					asked.push(this.constructor.name);
					return this.accept ? { accept: true } : null;
				}
			}
			class Accepting extends Invalidating {
				accept = true;
			}
			class Quiet extends LayoutHandler {
				onPassLimit() {
					asked.push("Quiet");
					return { accept: true };
				}
			}
			const original = Fragmenter.handlers;
			const run = (classes) => {
				Fragmenter.handlers = [...original, ...classes];
				const template = document.createElement("template");
				template.innerHTML = "<div id=\"only\" style=\"height:50px;margin:0\"></div>";
				const flow = new Fragmenter(template.content, { width: 300, height: 100 });
				try {
					flow.flow();
					return null;
				} catch (error) {
					return { name: error.name, handlers: error.handlers.map((h) => h.constructor.name), elements: error.elements.length };
				} finally {
					flow.destroy();
				}
			};
			try {
				const allAccept = run([Accepting, Quiet]);
				const askedAccepting = [...asked];
				asked.length = 0;
				const mixed = run([Invalidating, Accepting, Quiet]);
				return { allAccept, askedAccepting, mixed, askedMixed: asked };
			} finally {
				Fragmenter.handlers = original;
			}
		});
		expect(result.allAccept).toBeNull();
		expect(result.askedAccepting).toEqual(["Accepting"]);
		expect(result.mixed).toEqual({ name: "LayoutPassLimitError", handlers: ["Invalidating"], elements: 1 });
		expect(result.askedMixed).toEqual(["Invalidating", "Accepting"]);
	});

	test("ends settlement after a rebuild and rejects a second rebuild request", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			let instances = 0;
			class Rebuilder extends LayoutHandler {
				prepareContent() {
					instances++;
					this.context.registerLayoutPass(3);
				}
				afterLayoutPass() {
					return { rebuild: true };
				}
			}
			const original = Fragmenter.handlers;
			Fragmenter.handlers = [...original, Rebuilder];
			try {
				const template = document.createElement("template");
				template.innerHTML = "<p>One</p>";
				const flow = new Fragmenter(template.content, { width: 300, height: 100 });
				let error = null;
				try {
					flow.flow();
				} catch (e) {
					error = { name: e.name, message: e.message };
				}
				flow.destroy();
				return { error, instances };
			} finally {
				Fragmenter.handlers = original;
			}
		});
		expect(result.instances).toBe(2);
		expect(result.error).toEqual({
			name: "LayoutPassLimitError",
			message: "Layout rebuild requested after a rebuild: Rebuilder",
		});
	});
});
