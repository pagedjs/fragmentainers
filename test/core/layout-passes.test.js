import { test, expect } from "../browser-fixture.js";

test.describe("Fragmenter layout passes", () => {
	test("yields each fragmentainer as it is laid out and runs deferred passes before composing the last", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class PassProbe extends LayoutHandler {
				init() {
					this.laidOut = 0;
					this.afterLayoutPassCount = 0;
					this.composed = 0;
					this.passesAtCompose = [];
				}

				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterLayout() {
					this.laidOut++;
					return null;
				}

				afterLayoutPass() {
					this.afterLayoutPassCount++;
					return null;
				}

				afterRender() {
					this.composed++;
					this.passesAtCompose.push(this.afterLayoutPassCount);
				}
			}

			const content = () => {
				const template = document.createElement("template");
				template.innerHTML = `<div class="deferred" style="margin:0;padding:0">
					<div style="height:100px">A</div>
					<div style="height:100px">B</div>
					<div style="height:100px">C</div>
				</div>`;
				return template.content;
			};
			const ordinarySheet = new CSSStyleSheet();
			ordinarySheet.replaceSync(".deferred { color: black; }");
			const registeredSheet = new CSSStyleSheet();
			registeredSheet.replaceSync(".deferred { --test-layout-pass: registered; }");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, PassProbe];
			let ordinary;
			let registered;
			try {
				ordinary = new Fragmenter(content(), {
					width: 300,
					height: 100,
					styles: [ordinarySheet],
				});
				const ordinaryFirst = ordinary.next();
				const ordinaryProbe = ordinary.handlers.get(PassProbe);

				registered = new Fragmenter(content(), {
					width: 300,
					height: 100,
					styles: [registeredSheet],
				});
				const registeredFirst = registered.next();
				const registeredProbe = registered.handlers.get(PassProbe);
				const firstState = {
					laidOut: registeredProbe.laidOut,
					afterLayoutPass: registeredProbe.afterLayoutPassCount,
					composed: registeredProbe.composed,
				};
				const remaining = [registered.next(), registered.next(), registered.next()];

				return {
					ordinary: {
						index: ordinaryFirst.value.fragmentIndex,
						done: ordinaryFirst.done,
						laidOut: ordinaryProbe.laidOut,
						afterLayoutPass: ordinaryProbe.afterLayoutPassCount,
						composed: ordinaryProbe.composed,
					},
					registered: {
						firstIndex: registeredFirst.value.fragmentIndex,
						firstDone: registeredFirst.done,
						firstState,
						remaining: remaining.map((entry) => ({
							index: entry.value?.fragmentIndex ?? null,
							done: entry.done,
						})),
						laidOut: registeredProbe.laidOut,
						passesAtCompose: registeredProbe.passesAtCompose,
						layoutChangedFrom: registered.layoutChangedFrom,
					},
				};
			} finally {
				ordinary?.destroy();
				registered?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.ordinary).toEqual({
			index: 0,
			done: false,
			laidOut: 1,
			afterLayoutPass: 0,
			composed: 1,
		});
		expect(result.registered).toEqual({
			firstIndex: 0,
			firstDone: false,
			firstState: { laidOut: 1, afterLayoutPass: 0, composed: 1 },
			remaining: [
				{ index: 1, done: false },
				{ index: 2, done: false },
				{ index: null, done: true },
			],
			laidOut: 3,
			passesAtCompose: [0, 0, 1],
			layoutChangedFrom: null,
		});
	});

	test("revalidates only an invalidated fragment when its boundary is unchanged", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const hooks = [];
			let initialFragments;
			let identity;
			let layoutCount = 0;
			class EqualBoundary extends LayoutHandler {

				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root, pass, segment }) {
					this.target = root.querySelector("#target");
					hooks.push({ hook: "measure", pass, segment });
				}

				afterLayout() {
					layoutCount++;
					return null;
				}

				afterLayoutPass(context) {
					const locations = context.locate(this.target).map(({ index, isContinuation }) => ({
						index,
						isContinuation,
					}));
					hooks.push({
						hook: "after",
						pass: context.pass,
						fromIndex: context.fromIndex,
						locations,
					});
					if (context.pass === 0) {
						initialFragments = [...context.fragments];
						this.target.style.setProperty("--resolved-value", "1");
						return { invalidate: [this.target] };
					}
					identity = context.fragments.map(
						(fragment, index) => fragment === initialFragments[index],
					);
					return null;
				}
			}

			const makeContent = () => {
				const template = document.createElement("template");
				template.innerHTML = `<div style="margin:0;padding:0">
					<div style="height:100px">A</div>
					<div id="target" class="deferred" style="height:100px">B</div>
					<div style="height:100px">C</div>
				</div>`;
				return template.content;
			};
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(".deferred { --test-layout-pass: equal; }");
			const signature = (context) => ({
				blockSizes: context.fragments.map((fragment) => fragment.blockSize),
				text: context.map((element) => element.textContent.trim()),
			});

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, EqualBoundary];
			let layout;
			let fresh;
			try {
				layout = new Fragmenter(makeContent(), {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				const settled = layout.flow();
				const settledSignature = signature(settled);
				layout.destroy();
				layout = null;

				Fragmenter.handlers = originalHandlers;
				fresh = new Fragmenter(makeContent(), {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				const freshSignature = signature(fresh.flow());
				return { hooks, identity, layoutCount, settledSignature, freshSignature };
			} finally {
				layout?.destroy();
				fresh?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.hooks).toEqual([
			{ hook: "measure", pass: 0, segment: 0 },
			{
				hook: "after",
				pass: 0,
				fromIndex: 0,
				locations: [{ index: 1, isContinuation: false }],
			},
			{
				hook: "after",
				pass: 1,
				fromIndex: 1,
				locations: [{ index: 1, isContinuation: false }],
			},
		]);
		expect(result.identity).toEqual([true, false, true]);
		expect(result.layoutCount).toBe(4);
		expect(result.settledSignature).toEqual(result.freshSignature);
	});

	test("reruns the invalidated tail when a fragment boundary moves", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const hooks = [];
			let initialFragments;
			let identity;
			class MovingBoundary extends LayoutHandler {

				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#target");
				}

				afterLayoutPass(context) {
					hooks.push({ hook: "after", pass: context.pass, fromIndex: context.fromIndex });
					if (context.pass === 0) {
						initialFragments = [...context.fragments];
						this.target.style.setProperty("--resolved-height", "100px");
						return { invalidate: [this.target] };
					}
					identity = context.fragments.map(
						(fragment, index) => fragment === initialFragments[index],
					);
					return null;
				}
			}

			const makeContent = (resolved = false) => {
				const template = document.createElement("template");
				template.innerHTML = `<div style="margin:0;padding:0">
					<div style="height:100px">A</div>
					<div id="target" class="deferred" style="${resolved ? "--resolved-height:100px" : ""}">B</div>
					<div style="height:50px">C</div>
					<div style="height:100px">D</div>
				</div>`;
				return template.content;
			};
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`.deferred {
				height: var(--resolved-height, 50px);
				--test-layout-pass: moving;
			}`);
			const signature = (context) => ({
				blockSizes: context.fragments.map((fragment) => fragment.blockSize),
				text: context.map((element) => element.textContent.trim()),
			});

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, MovingBoundary];
			let layout;
			let fresh;
			try {
				layout = new Fragmenter(makeContent(), {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				const settled = layout.flow();
				const settledSignature = signature(settled);
				layout.destroy();
				layout = null;

				Fragmenter.handlers = originalHandlers;
				fresh = new Fragmenter(makeContent(true), {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				const freshSignature = signature(fresh.flow());
				return { hooks, identity, settledSignature, freshSignature };
			} finally {
				layout?.destroy();
				fresh?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.hooks).toEqual([
			{ hook: "after", pass: 0, fromIndex: 0 },
			{ hook: "after", pass: 1, fromIndex: 1 },
		]);
		expect(result.identity).toEqual([true, false, false, false]);
		expect(result.settledSignature).toEqual(result.freshSignature);
	});

	test("iteration ends on the settled layout and reports the first yielded fragmentainer it replaced", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class MovingBoundary extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#target");
				}

				afterLayoutPass(context) {
					if (context.pass > 0) return null;
					this.target.style.setProperty("--resolved-height", "100px");
					return { invalidate: [this.target] };
				}
			}

			const template = document.createElement("template");
			template.innerHTML = `<div style="margin:0;padding:0">
				<div style="height:100px">A</div>
				<div id="target" class="deferred">B</div>
				<div style="height:50px">C</div>
				<div style="height:50px">D</div>
			</div>`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`.deferred {
				height: var(--resolved-height, 50px);
				--test-layout-pass: moving;
			}`);
			const text = (element) => element.textContent.replace(/\s+/g, "");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, MovingBoundary];
			let layout;
			try {
				layout = new Fragmenter(template.content, {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				const yielded = [];
				const changedWhileLayingOut = [];
				for (const element of layout) {
					yielded.push({ index: element.fragmentIndex, text: text(element) });
					changedWhileLayingOut.push(layout.layoutChangedFrom);
				}
				const changedFrom = layout.layoutChangedFrom;
				const replacements = [...layout.flow({ start: changedFrom, stop: 2 })].map((element) => ({
					index: element.fragmentIndex,
					text: text(element),
				}));
				return {
					yielded,
					changedWhileLayingOut,
					changedFrom,
					replacements,
					settled: layout.fragments.length,
				};
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.yielded).toEqual([
			{ index: 0, text: "A" },
			{ index: 1, text: "BC" },
			{ index: 2, text: "CD" },
		]);
		expect(result.changedWhileLayingOut).toEqual([null, null, 1]);
		expect(result.changedFrom).toBe(1);
		expect(result.replacements).toEqual([{ index: 1, text: "B" }]);
		expect(result.settled).toBe(3);
	});

	test("rebuilds from zero and reports the new pass during measurement setup", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const hooks = [];
			let requestedRebuild = false;
			class RebuildPass extends LayoutHandler {

				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root, pass, segment }) {
					this.root = root;
					hooks.push({ hook: "measure", pass, segment });
				}

				afterLayoutPass(context) {
					hooks.push({ hook: "after", pass: context.pass, fromIndex: context.fromIndex });
					if (!requestedRebuild) {
						requestedRebuild = true;
						const added = document.createElement("div");
						added.id = "added";
						added.style.height = "100px";
						added.textContent = "C";
						this.root.querySelector("#content").appendChild(added);
						return { rebuild: true };
					}
					return null;
				}
			}

			const content = (includeAdded = false) => {
				const template = document.createElement("template");
				template.innerHTML = `<div id="content" class="deferred" style="margin:0;padding:0">
					<div style="height:100px">A</div>
					<div style="height:100px">B</div>
					${includeAdded ? '<div id="added" style="height:100px">C</div>' : ""}
				</div>`;
				return template.content;
			};
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				.deferred { --test-layout-pass: rebuild; }
				.deferred::before { content: ""; }
			`);
			const styles = [sheet];
			const signature = (context) => ({
				blockSizes: context.fragments.map((fragment) => fragment.blockSize),
				text: context.map((element) => element.textContent.trim()),
			});

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, RebuildPass];
			let layout;
			let fresh;
			try {
				layout = new Fragmenter(content(), {
					width: 300,
					height: 100,
					styles,
				});
				const settled = layout.flow();
				const settledSignature = signature(settled);
				layout.destroy();
				layout = null;

				Fragmenter.handlers = originalHandlers;
				fresh = new Fragmenter(content(true), {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				const freshSignature = signature(fresh.flow());
				return { hooks, settledSignature, freshSignature, styleCount: styles.length };
			} finally {
				layout?.destroy();
				fresh?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.hooks).toEqual([
			{ hook: "measure", pass: 0, segment: 0 },
			{ hook: "after", pass: 0, fromIndex: 0 },
			{ hook: "measure", pass: 1, segment: 0 },
			{ hook: "after", pass: 1, fromIndex: 0 },
		]);
		expect(result.settledSignature).toEqual(result.freshSignature);
		// Rule processing leaves the caller's array alone across the rebuild.
		expect(result.styleCount).toBe(1);
	});

	test("accepts the last layout when a registered handler accepts its pass limit", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const passes = [];
			const limits = [];
			class AcceptedPass extends LayoutHandler {

				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(1);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#target");
				}

				afterLayoutPass(context) {
					passes.push(context.pass);
					this.target.toggleAttribute("data-changing");
					return { invalidate: [this.target] };
				}

				onPassLimit(context) {
					limits.push({
						pass: context.pass,
						locations: context.locate(this.target).map(({ index }) => index),
					});
					return { accept: true, reason: "test accepts the last layout" };
				}
			}

			const template = document.createElement("template");
			template.innerHTML = `<div class="deferred" style="margin:0;padding:0">
				<div id="target" style="height:100px">A</div>
				<div style="height:100px">B</div>
			</div>`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(".deferred { --test-layout-pass: accepted; }");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, AcceptedPass];
			let layout;
			try {
				layout = new Fragmenter(template.content, {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				const context = layout.flow();
				return {
					passes,
					limits,
					blockSizes: context.fragments.map((fragment) => fragment.blockSize),
				};
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result).toEqual({
			passes: [0, 1],
			limits: [{ pass: 1, locations: [0] }],
			blockSizes: [100, 100],
		});
	});

	test("throws LayoutPassLimitError when no registered handler accepts the limit", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutPassLimitError } = await import(
				"/src/fragmentation/fragmenter.js"
			);
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class RejectedPass extends LayoutHandler {

				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(1);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#changing-target");
				}

				afterLayoutPass() {
					this.target.toggleAttribute("data-changing");
					return { invalidate: [this.target] };
				}
			}

			const template = document.createElement("template");
			template.innerHTML = `<div class="deferred" style="margin:0;padding:0">
				<div id="changing-target" style="height:100px">A</div>
			</div>`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(".deferred { --test-layout-pass: rejected; }");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, RejectedPass];
			let layout;
			try {
				layout = new Fragmenter(template.content, {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				try {
					layout.flow();
					return { threw: false };
				} catch (error) {
					return {
						threw: true,
						isLimitError: error instanceof LayoutPassLimitError,
						name: error.name,
						message: error.message,
					};
				}
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.threw).toBe(true);
		expect(result.isLimitError).toBe(true);
		expect(result.name).toBe("LayoutPassLimitError");
		expect(result.message).toContain("RejectedPass");
		expect(result.message).toContain("changing-target");
	});

	test("public reflow re-enters the registered pass loop", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const hooks = [];
			class ReflowPass extends LayoutHandler {

				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#target");
				}

				afterLayoutPass(context) {
					hooks.push({ hook: "after", pass: context.pass, fromIndex: context.fromIndex });
					if (context.pass === 0) {
						this.target.toggleAttribute("data-resolved");
						return { invalidate: [this.target] };
					}
					return null;
				}
			}

			const template = document.createElement("template");
			template.innerHTML = `<div class="deferred" style="margin:0;padding:0">
				<div style="height:100px">A</div>
				<div id="target" style="height:100px">B</div>
				<div style="height:100px">C</div>
			</div>`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(".deferred { --test-layout-pass: reflow; }");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, ReflowPass];
			let layout;
			try {
				layout = new Fragmenter(template.content, {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				const initial = layout.flow();
				const reflowed = layout.reflow(0);
				return {
					hooks,
					initial: initial.fragments.map((fragment) => fragment.blockSize),
					reflowed: reflowed.fragments.map((fragment) => fragment.blockSize),
				};
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.hooks).toEqual([
			{ hook: "after", pass: 0, fromIndex: 0 },
			{ hook: "after", pass: 1, fromIndex: 1 },
			{ hook: "after", pass: 0, fromIndex: 0 },
			{ hook: "after", pass: 1, fromIndex: 1 },
		]);
		expect(result.initial).toEqual([100, 100, 100]);
		expect(result.reflowed).toEqual(result.initial);
	});
	test("keeps every yielded fragmentainer when settling leaves each boundary in place", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class EqualBoundary extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#target");
				}

				afterLayoutPass(context) {
					if (context.pass > 0) return null;
					this.target.style.setProperty("--resolved-value", "1");
					return { invalidate: [this.target] };
				}
			}

			const template = document.createElement("template");
			template.innerHTML = `<div style="margin:0;padding:0">
				<div style="height:100px">A</div>
				<div id="target" class="deferred" style="height:100px">B</div>
				<div style="height:100px">C</div>
			</div>`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(".deferred { --test-layout-pass: equal; }");
			const text = (element) => element.textContent.replace(/\s+/g, "");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, EqualBoundary];
			let layout;
			try {
				layout = new Fragmenter(template.content, {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				const yielded = [];
				const changed = [];
				for (const element of layout) {
					yielded.push({ index: element.fragmentIndex, text: text(element) });
					changed.push(layout.layoutChangedFrom);
				}
				const settled = [...layout.flow()].map((element) => ({
					index: element.fragmentIndex,
					text: text(element),
				}));
				return { yielded, changed, settled };
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.changed).toEqual([null, null, null]);
		expect(result.yielded).toEqual([
			{ index: 0, text: "A" },
			{ index: 1, text: "B" },
			{ index: 2, text: "C" },
		]);
		expect(result.yielded).toEqual(result.settled);
	});

	test("ends iteration at the settled count when settling removes a fragmentainer", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class ShrinkingTarget extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#target");
				}

				afterLayoutPass(context) {
					if (context.pass > 0) return null;
					this.target.style.setProperty("--resolved-height", "0px");
					return { invalidate: [this.target] };
				}
			}

			const template = document.createElement("template");
			template.innerHTML = `<div style="margin:0;padding:0">
				<div style="height:100px">A</div>
				<div id="target" class="deferred">B</div>
				<div style="height:100px">C</div>
			</div>`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`.deferred {
				height: var(--resolved-height, 100px);
				--test-layout-pass: shrinking;
			}`);
			const text = (element) => element.textContent.replace(/\s+/g, "");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, ShrinkingTarget];
			let layout;
			try {
				layout = new Fragmenter(template.content, {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				const yielded = [];
				for (const element of layout) {
					yielded.push({ index: element.fragmentIndex, text: text(element) });
				}
				return {
					yielded,
					changedFrom: layout.layoutChangedFrom,
					settled: layout.fragments.length,
				};
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.yielded).toEqual([
			{ index: 0, text: "A" },
			{ index: 1, text: "B" },
		]);
		expect(result.changedFrom).toBe(1);
		expect(result.settled).toBe(2);
	});

	test("yields every extra settled fragmentainer when settling lengthens the layout", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class GrowingTarget extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#target");
				}

				afterLayoutPass(context) {
					if (context.pass > 0) return null;
					this.target.style.setProperty("--resolved-height", "300px");
					return { invalidate: [this.target] };
				}
			}

			const template = document.createElement("template");
			template.innerHTML = `<div style="margin:0;padding:0">
				<div style="height:100px">A</div>
				<div id="target" class="deferred">B</div>
				<div style="height:50px">C</div>
			</div>`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`.deferred {
				height: var(--resolved-height, 50px);
				--test-layout-pass: growing;
			}`);
			const text = (element) => element.textContent.replace(/\s+/g, "");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, GrowingTarget];
			let layout;
			try {
				layout = new Fragmenter(template.content, {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				const first = layout.next();
				const yielded = [{ index: first.value.fragmentIndex, text: text(first.value) }];
				for (const element of layout) {
					yielded.push({ index: element.fragmentIndex, text: text(element) });
				}
				return {
					yielded,
					changedFrom: layout.layoutChangedFrom,
					settled: layout.fragments.length,
				};
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.settled).toBe(5);
		expect(result.yielded.map(({ index }) => index)).toEqual([0, 1, 2, 3, 4]);
		expect(result.yielded[0].text).toBe("A");
		expect(result.yielded[4].text).toBe("C");
		expect(result.changedFrom).toBe(null);
	});

	test("reports the flow start as changed when a pass rebuilds after a fragmentainer was yielded", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			let requestedRebuild = false;
			class RebuildPass extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.root = root;
				}

				afterLayoutPass() {
					if (requestedRebuild) return null;
					requestedRebuild = true;
					const added = document.createElement("div");
					added.style.height = "100px";
					added.textContent = "C";
					this.root.querySelector("#content").appendChild(added);
					return { rebuild: true };
				}
			}

			const content = (pages) => {
				const template = document.createElement("template");
				template.innerHTML = `<div id="content" class="deferred" style="margin:0;padding:0">
					${pages.map((label) => `<div style="height:100px">${label}</div>`).join("")}
				</div>`;
				return template.content;
			};
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				.deferred { --test-layout-pass: rebuild; }
				.deferred::before { content: ""; }
			`);
			const text = (element) => element.textContent.replace(/\s+/g, "");
			const iterate = (pages) => {
				requestedRebuild = false;
				const layout = new Fragmenter(content(pages), {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				try {
					const yielded = [...layout].map((element) => ({
						index: element.fragmentIndex,
						text: text(element),
					}));
					return { yielded, changedFrom: layout.layoutChangedFrom };
				} finally {
					layout.destroy();
				}
			};

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, RebuildPass];
			try {
				return { twoPages: iterate(["A", "B"]), onePage: iterate(["A"]) };
			} finally {
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.twoPages).toEqual({
			yielded: [
				{ index: 0, text: "A" },
				{ index: 1, text: "B" },
				{ index: 2, text: "C" },
			],
			changedFrom: 0,
		});
		// One page: settling runs before anything is yielded.
		expect(result.onePage).toEqual({
			yielded: [
				{ index: 0, text: "A" },
				{ index: 1, text: "C" },
			],
			changedFrom: null,
		});
	});

	test("fires afterFlow once during iteration, after the deferred passes and before the last fragmentainer is composed", async ({ page }) => {
		const events = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const events = [];
			class OrderProbe extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#target");
				}

				afterLayoutPass(context) {
					events.push(`pass ${context.pass}`);
					if (context.pass > 0) return null;
					this.target.style.setProperty("--resolved-value", "1");
					return { invalidate: [this.target] };
				}

				afterFlow() {
					events.push("afterFlow");
				}

				afterRender({ element }) {
					events.push(`compose ${element.fragmentIndex}`);
				}
			}

			const template = document.createElement("template");
			template.innerHTML = `<div style="margin:0;padding:0">
				<div id="target" class="deferred" style="height:100px">A</div>
				<div style="height:100px">B</div>
				<div style="height:100px">C</div>
			</div>`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(".deferred { --test-layout-pass: order; }");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, OrderProbe];
			let layout;
			try {
				layout = new Fragmenter(template.content, {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				for (const element of layout) events.push(`yield ${element.fragmentIndex}`);
				return events;
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(events).toEqual([
			"compose 0",
			"yield 0",
			"compose 1",
			"yield 1",
			"pass 0",
			"pass 1",
			"afterFlow",
			"compose 2",
			"yield 2",
		]);
	});

	test("throws LayoutPassLimitError from the next() call that finishes layout", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutPassLimitError } = await import(
				"/src/fragmentation/fragmenter.js"
			);
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class RejectedPass extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(1);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#changing-target");
				}

				afterLayoutPass() {
					this.target.toggleAttribute("data-changing");
					return { invalidate: [this.target] };
				}
			}

			const template = document.createElement("template");
			template.innerHTML = `<div class="deferred" style="margin:0;padding:0">
				<div id="changing-target" style="height:100px">A</div>
				<div style="height:100px">B</div>
			</div>`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(".deferred { --test-layout-pass: rejected; }");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, RejectedPass];
			let layout;
			try {
				layout = new Fragmenter(template.content, {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				const yielded = [];
				try {
					for (let call = 0; call < 3; call++) {
						const entry = layout.next();
						yielded.push(entry.done ? null : entry.value.fragmentIndex);
					}
					return { yielded, threw: false };
				} catch (error) {
					return { yielded, threw: true, isLimitError: error instanceof LayoutPassLimitError };
				}
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result).toEqual({ yielded: [0], threw: true, isLimitError: true });
	});

	test("composes a range after iteration from the settled layout without laying out again", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const counts = { laidOut: 0, passes: 0 };
			class MovingBoundary extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#target");
				}

				afterLayout() {
					counts.laidOut++;
					return null;
				}

				afterLayoutPass(context) {
					counts.passes++;
					if (context.pass > 0) return null;
					this.target.style.setProperty("--resolved-height", "100px");
					return { invalidate: [this.target] };
				}
			}

			const template = document.createElement("template");
			template.innerHTML = `<div style="margin:0;padding:0">
				<div style="height:100px">A</div>
				<div id="target" class="deferred">B</div>
				<div style="height:50px">C</div>
				<div style="height:50px">D</div>
			</div>`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`.deferred {
				height: var(--resolved-height, 50px);
				--test-layout-pass: moving;
			}`);
			const text = (element) => element.textContent.replace(/\s+/g, "");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, MovingBoundary];
			let layout;
			try {
				layout = new Fragmenter(template.content, {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				for (const element of layout) void element;
				const afterIteration = { ...counts };
				const range = [...layout.flow({ start: 1, stop: 3 })].map((element) => ({
					index: element.fragmentIndex,
					text: text(element),
				}));
				return { afterIteration, afterRange: { ...counts }, range };
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.afterRange).toEqual(result.afterIteration);
		expect(result.range).toEqual([
			{ index: 1, text: "B" },
			{ index: 2, text: "CD" },
		]);
	});

	test("reports no changed fragmentainer after flow() or reflow() even when a pass moved a boundary", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const passes = [];
			class TogglingBoundary extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#target");
				}

				afterLayoutPass(context) {
					passes.push(context.pass);
					if (context.pass > 0) return null;
					this.target.toggleAttribute("data-resolved");
					return { invalidate: [this.target] };
				}
			}

			const content = () => {
				const template = document.createElement("template");
				template.innerHTML = `<div style="margin:0;padding:0">
					<div style="height:100px">A</div>
					<div id="target" class="deferred">B</div>
					<div style="height:50px">C</div>
					<div style="height:50px">D</div>
				</div>`;
				return template.content;
			};
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				.deferred { height: 50px; --test-layout-pass: toggling; }
				.deferred[data-resolved] { height: 100px; }
			`);
			const blockSizes = (context) => context.fragments.map((fragment) => fragment.blockSize);

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, TogglingBoundary];
			let flowed;
			let reflowed;
			try {
				flowed = new Fragmenter(content(), { width: 300, height: 100, styles: [sheet] });
				const flowSizes = blockSizes(flowed.flow());
				const afterFlow = flowed.layoutChangedFrom;

				reflowed = new Fragmenter(content(), { width: 300, height: 100, styles: [sheet] });
				const reflowSizes = blockSizes(reflowed.reflow(0));
				const afterReflow = reflowed.layoutChangedFrom;
				return { passes, flowSizes, afterFlow, reflowSizes, afterReflow };
			} finally {
				flowed?.destroy();
				reflowed?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.passes).toEqual([0, 1, 0, 1]);
		expect(result.flowSizes).toEqual([100, 100, 100]);
		expect(result.reflowSizes).toEqual(result.flowSizes);
		expect(result.afterFlow).toBe(null);
		expect(result.afterReflow).toBe(null);
	});

	test("reports the changed fragmentainer as an absolute index on a continued flow", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class MovingBoundary extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#target");
				}

				afterLayoutPass(context) {
					if (context.pass > 0) return null;
					this.target.style.setProperty("--resolved-height", "100px");
					return { invalidate: [this.target] };
				}
			}

			const template = document.createElement("template");
			template.innerHTML = `<div style="margin:0;padding:0">
				<div style="height:100px">A</div>
				<div id="target" class="deferred">B</div>
				<div style="height:50px">C</div>
				<div style="height:50px">D</div>
			</div>`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`.deferred {
				height: var(--resolved-height, 50px);
				--test-layout-pass: moving;
			}`);
			const text = (element) => element.textContent.replace(/\s+/g, "");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, MovingBoundary];
			let layout;
			try {
				layout = new Fragmenter(template.content, {
					width: 300,
					height: 100,
					styles: [sheet],
					continuation: { fragmentainerIndex: 5, blockOffset: 0 },
				});
				const yielded = [...layout].map((element) => ({
					index: element.fragmentIndex,
					text: text(element),
				}));
				return { yielded, changedFrom: layout.layoutChangedFrom };
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.yielded).toEqual([
			{ index: 5, text: "A" },
			{ index: 6, text: "BC" },
			{ index: 7, text: "CD" },
		]);
		expect(result.changedFrom).toBe(6);
	});

	test("composes the replacement on a continued flow from a range counted from its first fragmentainer", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class MovingBoundary extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#target");
				}

				afterLayoutPass(context) {
					if (context.pass > 0) return null;
					this.target.style.setProperty("--resolved-height", "100px");
					return { invalidate: [this.target] };
				}
			}

			const template = document.createElement("template");
			template.innerHTML = `<div style="margin:0;padding:0">
				<div style="height:100px">A</div>
				<div id="target" class="deferred">B</div>
				<div style="height:50px">C</div>
				<div style="height:50px">D</div>
			</div>`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`.deferred {
				height: var(--resolved-height, 50px);
				--test-layout-pass: moving;
			}`);
			const text = (element) => element.textContent.replace(/\s+/g, "");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, MovingBoundary];
			let layout;
			try {
				layout = new Fragmenter(template.content, {
					width: 300,
					height: 100,
					styles: [sheet],
					continuation: { fragmentainerIndex: 5, blockOffset: 0 },
				});
				for (const element of layout) void element;
				const changedFrom = layout.layoutChangedFrom;
				const replacement = [...layout.flow({ start: changedFrom - 5, stop: changedFrom - 4 })].map(
					(element) => ({ index: element.fragmentIndex, text: text(element) }),
				);
				return { changedFrom, replacement };
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.changedFrom).toBe(6);
		expect(result.replacement).toEqual([{ index: 6, text: "B" }]);
	});

	test("settles once and ends on the settled layout when iteration resumes after an early exit", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const events = [];
			class MovingBoundary extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.target = root.querySelector("#target");
				}

				afterLayoutPass(context) {
					events.push(`pass ${context.pass}`);
					if (context.pass > 0) return null;
					this.target.style.setProperty("--resolved-height", "100px");
					return { invalidate: [this.target] };
				}

				afterFlow() {
					events.push("afterFlow");
				}
			}

			const template = document.createElement("template");
			template.innerHTML = `<div style="margin:0;padding:0">
				<div style="height:100px">A</div>
				<div id="target" class="deferred">B</div>
				<div style="height:50px">C</div>
				<div style="height:50px">D</div>
			</div>`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`.deferred {
				height: var(--resolved-height, 50px);
				--test-layout-pass: moving;
			}`);
			const text = (element) => element.textContent.replace(/\s+/g, "");

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, MovingBoundary];
			let layout;
			try {
				layout = new Fragmenter(template.content, {
					width: 300,
					height: 100,
					styles: [sheet],
				});
				const yielded = [];
				for (const element of layout) {
					yielded.push({ index: element.fragmentIndex, text: text(element) });
					break;
				}
				for (const element of layout) {
					yielded.push({ index: element.fragmentIndex, text: text(element) });
				}
				return {
					yielded,
					events,
					changedFrom: layout.layoutChangedFrom,
					settled: layout.fragments.length,
				};
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.yielded).toEqual([
			{ index: 0, text: "A" },
			{ index: 1, text: "BC" },
			{ index: 2, text: "CD" },
		]);
		expect(result.events).toEqual(["pass 0", "pass 1", "afterFlow"]);
		expect(result.changedFrom).toBe(1);
		expect(result.settled).toBe(3);
	});
});

// Four fragmentainers with slack, separated by forced breaks, and a parallel
// flow holding the note of each one's call. The first pass grows
// the notes named by `grow` and invalidates the calls named by `invalidate`.
// Returns the note-area height of each element iteration yielded and of
// each element flow() composes from the settled layout.
function layOutNotes(page, { grow, invalidate }) {
	return page.evaluate(async ({ grow, invalidate }) => {
		const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
		const { ParallelFlow } = await import("/src/fragmentation/parallel-flow.js");
		const { LayoutHandler } = await import("/src/handlers/handler.js");
		const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

		const ids = ["a", "b", "c", "d"];
		const holds = (fragment, element) =>
			fragment.node?.element === element ||
			fragment.childFragments.some((child) => holds(child, element));

		class Notes extends LayoutHandler {
			#flow;
			#host;
			#notes = new Map();
			#calls = new Map();

			init() {
				const holdsRef = (fragment, call) => holds(fragment, call);
				this.#flow = new ParallelFlow(this.context, {
					getMaxBlockSize: () => 50,
					getReservation: ({ fragment }) => fragment.blockSize,
					extractChildren: ({ fragment }) => {
						const children = [];
						for (const [id, call] of this.#calls) {
							if (holdsRef(fragment, call)) children.push(this.#notes.get(id).node);
						}
						return { children, pushForward: [] };
					},
					compose: ({ element, fragment, breakToken }) => {
						if (fragment.blockSize === 0) return;
						const area = document.createElement("aside");
						area.style.setProperty("height", `${fragment.blockSize}px`);
						area.style.setProperty("overflow", "hidden");
						area.appendChild(fragment.build(breakToken));
						element.appendChild(area);
					},
				});
				this.#host = document.createElement("div");
				this.#host.style.cssText = "position:absolute;left:-9999px;width:300px";
				for (const id of ids) {
					const body = document.createElement("div");
					body.style.cssText = "height:var(--note-height, 10px);margin:0";
					body.textContent = id;
					this.#host.appendChild(body);
					const node = new ElementLayoutNode(body);
					node.context = this.context;
					this.#notes.set(id, { body, node });
				}
				document.body.appendChild(this.#host);
			}

			matchRule({ rule }) {
				if (rule.style.getPropertyValue("--test-layout-pass")) {
					this.context.registerLayoutPass(2);
				}
			}

			afterMeasure({ root }) {
				for (const call of root.querySelectorAll("[data-call]")) {
					this.#calls.set(call.dataset.call, call);
				}
			}

			getFlow() {
				return this.#flow;
			}

			afterLayoutPass({ pass }) {
				if (pass > 0) return null;
				for (const id of grow) {
					this.#notes.get(id).body.style.setProperty("--note-height", "20px");
				}
				return { invalidate: invalidate.map((id) => this.#calls.get(id)) };
			}

			destroy() {
				this.#flow?.destroy();
				this.#host?.remove();
			}
		}

		const template = document.createElement("template");
		template.innerHTML = ids
			.map((id, index) => {
				const breakBefore = index > 0 ? "break-before:page;" : "";
				return `<div data-call="${id}" style="height:20px;margin:0;${breakBefore}">${id}</div>`;
			})
			.join("");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("[data-call] { --test-layout-pass: notes; }");
		const areas = (elements) =>
			elements.map((element) => element.querySelector("aside")?.style.height ?? null);

		const originalHandlers = Fragmenter.handlers;
		Fragmenter.handlers = [...originalHandlers, Notes];
		let layout;
		try {
			layout = new Fragmenter(template.content, { width: 300, height: 100, styles: [sheet] });
			const shown = areas([...layout]);
			const changedFrom = layout.layoutChangedFrom;
			const settled = areas([...layout.flow()]);
			return { shown, changedFrom, settled };
		} finally {
			layout?.destroy();
			Fragmenter.handlers = originalHandlers;
		}
	}, { grow, invalidate });
}

test.describe("Fragmenter layout passes that leave every break in place", () => {
	test("reports a yielded fragmentainer whose parallel-flow fragment grew", async ({ page }) => {
		const result = await layOutNotes(page, { grow: ["b"], invalidate: ["b"] });

		expect(result).toEqual({
			shown: ["10px", "10px", "10px", "10px"],
			changedFrom: 1,
			settled: ["10px", "20px", "10px", "10px"],
		});
	});

	test("reports nothing when every revalidated fragmentainer composes as before", async ({ page }) => {
		const result = await layOutNotes(page, { grow: [], invalidate: ["a", "b", "c", "d"] });

		expect(result.changedFrom).toBe(null);
		expect(result.shown).toEqual(result.settled);
	});

	test("reports the lowest yielded fragmentainer whose composition changed among those revalidated", async ({ page }) => {
		const result = await layOutNotes(page, { grow: ["b", "c"], invalidate: ["a", "b", "c", "d"] });

		expect(result).toEqual({
			shown: ["10px", "10px", "10px", "10px"],
			changedFrom: 1,
			settled: ["10px", "20px", "20px", "10px"],
		});
	});

	test("reports a yielded fragmentainer invalidated by a handler that composes into it", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");

			class Label extends LayoutHandler {
				label = "old";
				init() {
					this.context.registerLayoutPass(2);
				}
				prepareContent({ content }) {
					this.target = content.querySelector("#b");
				}
				afterLayoutPass() {
					if (this.label === "new") return null;
					this.label = "new";
					return { invalidate: [this.target] };
				}
				renderFragment({ element }) {
					element.dataset.label = this.label;
				}
			}
			const template = document.createElement("template");
			template.innerHTML = ["a", "b", "c"].map((id) => `<div id="${id}" style="height:100px"></div>`).join("");
			const flow = new Fragmenter(template.content, { width: 200, height: 100, handlers: [Label] });
			const labels = [...flow].map((element) => element.dataset.label);
			const changedFrom = flow.layoutChangedFrom;
			flow.destroy();
			return { labels, changedFrom };
		});

		expect(result).toEqual({ labels: ["old", "old", "new"], changedFrom: 1 });
	});

	for (const [label, isPrivate, changedFrom] of [["a private", true, null], ["any other", false, 0]]) {
		test(`a pass that changes ${label} counter ${isPrivate ? "keeps" : "replaces"} the yielded fragmentainers`, async ({ page }) => {
			const result = await page.evaluate(async (isPrivate) => {
				const { Fragmenter, LayoutHandler } = await import("/src/index.js");

				class Reference extends LayoutHandler {
					matchRule() {
						this.context.registerLayoutPass(2);
						if (isPrivate) this.context.registerPrivateCounter("--ref");
					}
					prepareContent({ content }) {
						this.target = content.querySelector("#a");
						this.target.style.counterReset = "--ref 0";
					}
					afterLayoutPass() {
						if (this.settled) return null;
						this.settled = true;
						this.target.style.counterReset = "--ref 3";
						return { invalidate: [this.target] };
					}
				}
				const sheet = new CSSStyleSheet();
				sheet.replaceSync("#a::after { content: counter(--ref); }");
				const template = document.createElement("template");
				template.innerHTML = ["a", "b", "c"].map((id) => `<div id="${id}" style="height:100px"></div>`).join("");
				const flow = new Fragmenter(template.content, { width: 200, height: 100, styles: [sheet], handlers: [Reference] });
				const [first] = [...flow];
				const changedFrom = flow.layoutChangedFrom;
				const text = first.querySelector("frag-pseudo").textContent;
				flow.destroy();
				return { text, changedFrom };
			}, isPrivate);

			expect(result).toEqual({ text: "3", changedFrom });
		});
	}

	test("lays out the following fragmentainers again when a pass changes the counters a fragmentainer ends with", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class CounterStep extends LayoutHandler {
				matchRule({ rule }) {
					if (rule.style.getPropertyValue("--test-layout-pass")) {
						this.context.registerLayoutPass(2);
					}
				}

				afterMeasure({ root }) {
					this.target ??= root.querySelector("#target");
				}

				afterLayoutPass({ pass }) {
					if (pass > 0) return null;
					this.target.style.setProperty("--step", "5");
					return { invalidate: [this.target] };
				}
			}

			const content = () => {
				const template = document.createElement("template");
				template.innerHTML = `<div id="target" class="deferred" style="height:20px;margin:0">A</div>
					<div style="height:20px;margin:0;break-before:page">B</div>
					<div style="height:20px;margin:0;break-before:page">C</div>`;
				return template.content;
			};
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`.deferred {
				counter-increment: x var(--step, 1);
				--test-layout-pass: counter;
			}`);
			const settledSheet = new CSSStyleSheet();
			settledSheet.replaceSync(".deferred { counter-increment: x 5; }");
			const counters = (layout) =>
				layout.fragments.map((fragment) => fragment.counterState?.value("x") ?? null);

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, CounterStep];
			let layout;
			let fresh;
			try {
				layout = new Fragmenter(content(), { width: 300, height: 100, styles: [sheet] });
				layout.flow();
				Fragmenter.handlers = originalHandlers;
				fresh = new Fragmenter(content(), { width: 300, height: 100, styles: [settledSheet] });
				fresh.flow();
				return { settled: counters(layout), fresh: counters(fresh) };
			} finally {
				layout?.destroy();
				fresh?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.fresh).toEqual([5, 5, 5]);
		expect(result.settled).toEqual(result.fresh);
	});
});

// Two fragmentainers and a handler that invalidates on every pass with a
// budget of one; with `accept` it keeps the last layout at the limit. Runs
// `call` ("next", "iterate", "flow" or "reflow") on a fresh flow and reports
// what it yielded, the error it threw, the measurers left in the document
// afterwards, what two further next() calls return, and how many times
// afterFlow fired.
function settleUnsettled(page, { call, accept = false }) {
	return page.evaluate(async ({ call, accept }) => {
		const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
		const { LayoutHandler } = await import("/src/handlers/handler.js");

		let completions = 0;
		class Unsettled extends LayoutHandler {
			matchRule({ rule }) {
				if (rule.style.getPropertyValue("--test-layout-pass")) {
					this.context.registerLayoutPass(1);
				}
			}

			afterMeasure({ root }) {
				this.target ??= root.querySelector("#target");
			}

			afterLayoutPass() {
				this.target.toggleAttribute("data-changing");
				return { invalidate: [this.target] };
			}

			onPassLimit() {
				return accept ? { accept: true } : null;
			}

			afterFlow() {
				completions++;
			}
		}

		const template = document.createElement("template");
		template.innerHTML = `<div id="target" class="deferred" style="height:100px;margin:0">A</div>
			<div style="height:100px;margin:0">B</div>`;
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(".deferred { --test-layout-pass: unsettled; }");
		const text = (element) => element.textContent.trim();

		const originalHandlers = Fragmenter.handlers;
		Fragmenter.handlers = [...originalHandlers, Unsettled];
		let layout;
		try {
			layout = new Fragmenter(template.content, { width: 300, height: 100, styles: [sheet] });
			const yielded = [];
			let error = null;
			try {
				if (call === "next") {
					for (let step = layout.next(); !step.done; step = layout.next()) {
						yielded.push(text(step.value));
					}
				} else if (call === "flow") {
					layout.flow();
				} else {
					layout.reflow(0);
				}
			} catch (e) {
				error = e.name;
			}
			const measurers = document.querySelectorAll("content-measure").length;
			const later = [layout.next(), layout.next()].map((step) => ({
				done: step.done,
				text: step.value ? text(step.value) : null,
			}));
			return { yielded, error, measurers, later, completions };
		} finally {
			layout?.destroy();
			Fragmenter.handlers = originalHandlers;
		}
	}, { call, accept });
}

test.describe("Fragmenter settlement failure", () => {
	test("releases the measurer and ends iteration when next() throws at the pass limit", async ({ page }) => {
		const result = await settleUnsettled(page, { call: "next" });

		expect(result).toEqual({
			yielded: ["A"],
			error: "LayoutPassLimitError",
			measurers: 0,
			later: [{ done: true, text: null }, { done: true, text: null }],
			completions: 0,
		});
	});

	for (const call of ["flow", "reflow"]) {
		test(`releases the measurer when ${call}() throws at the pass limit`, async ({ page }) => {
			const result = await settleUnsettled(page, { call });

			expect(result.error).toBe("LayoutPassLimitError");
			expect(result.measurers).toBe(0);
			expect(result.completions).toBe(0);
		});
	}

	test("iteration ends on the accepted layout and releases the measurer when a handler accepts its pass limit", async ({ page }) => {
		const result = await settleUnsettled(page, { call: "next", accept: true });

		expect(result).toEqual({
			yielded: ["A", "B"],
			error: null,
			measurers: 0,
			later: [{ done: true, text: null }, { done: true, text: null }],
			completions: 1,
		});
	});
});
