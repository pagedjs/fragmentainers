import { test, expect } from "../browser-fixture.js";

test.describe("Handler claims", () => {
	test("reports available space and the block offset without consuming a claimed child's margins", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const available = {};
			const offsets = {};
			class ConditionalClaim extends LayoutHandler {
				beforeFragmentLayout() {
					return { reserved: { blockEnd: 20 } };
				}

				claimChild({ child, constraintSpace }) {
					const id = child.element?.id;
					if (!id) return false;
					const { availableInlineSize, availableBlockSize, blockOffsetInFragmentainer } = constraintSpace;
					available[id] = [availableInlineSize, availableBlockSize];
					offsets[id] = blockOffsetInFragmentainer;
					return child.element.matches("figure") && child.blockSize > availableBlockSize;
				}
			}
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("body { margin: 0; }");
			const template = document.createElement("template");
			template.innerHTML = `
				<section style="display:flow-root;padding:10px 0 15px;margin:0">
					<div id="first" style="height:40px;margin:0 0 20px"></div>
					<figure id="large" style="display:flow-root;height:150px;margin:30px 0 60px"></figure>
					<figure id="fits" style="display:flow-root;height:25px;margin:10px 0 0"></figure>
					<div id="last" style="height:30px;margin:0"></div>
				</section>`;
			const flow = new Fragmenter(template.content, {
				width: 240,
				height: 200,
				styles: [sheet],
				handlers: [ConditionalClaim],
			});
			const elements = [...flow];
			const ids = [...elements[0].querySelectorAll("[id]")].map((element) => element.id);
			flow.destroy();
			return { available, offsets, ids, pages: elements.length };
		});
		expect(result).toEqual({
			available: {
				first: [240, 155],
				large: [240, 85],
				fits: [240, 95],
				last: [240, 70],
			},
			offsets: {
				first: 10,
				large: 80,
				fits: 70,
				last: 95,
			},
			ids: ["first", "fits", "last"],
			pages: 1,
		});
	});

	test("resets attempt claims on convergence retry and earlyBreak", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			const settledClaims = [];
			let attempts = 0;
			class RetryProbe extends LayoutHandler {
				claimChild({ child }) {
					if (!child.element?.hasAttribute("data-claim")) return false;
					return true;
				}
				afterFragmentLayout({ claims }) {
					attempts++;
					settledClaims.push(claims.map(({ child }) => child.element?.id));
					if (attempts === 1) return { reserved: { blockEnd: 10 } };
					return { reserved: { blockEnd: 10 }, data: claims.map(({ child }) => child.element?.id) };
				}
			}
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("body { margin: 0; }");
			const template = document.createElement("template");
			template.innerHTML = `
				<div id="a" data-claim style="height:20px;margin:0"></div>
				<div id="b" style="height:20px;margin:0"></div>
				<div id="c" style="height:30px;margin:0;break-before:avoid"></div>
				<div id="d" style="height:30px;margin:0"></div>`;
			const flow = new Fragmenter(template.content, {
				width: 240,
				height: 80,
				styles: [sheet],
				handlers: [RetryProbe],
			});
			const fragments = flow.flow().fragments;
			const finalData = fragments[0].handlerPlacements.get(flow.handlers.get(RetryProbe)).data;
			flow.destroy();
			return { attempts, settledClaims, finalData };
		});
		expect(result.attempts).toBeGreaterThanOrEqual(2);
		expect(result.finalData).toEqual(["a"]);
	});

	test("composes a claimed child once when its container moves to the next page", async ({ page }) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			class Claim extends LayoutHandler {
				claimChild({ child }) {
					return child.element?.localName === "figure";
				}
				composeFragment({ element, claims }) {
					element.dataset.claimed = claims.length;
				}
			}
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("body, ul, p { margin: 0; font: 10px/30px monospace; }");
			const template = document.createElement("template");
			// The first page has 20px left, which no 30px line fits.
			template.innerHTML = `<div style="height:60px"></div>
				<ul><li><figure>F</figure><p>A<br>B<br>C</p></li></ul>`;
			const flow = new Fragmenter(template.content, {
				width: 200, height: 80, styles: [sheet], handlers: [Claim],
			});
			const claimed = [...flow].map((element) => element.dataset.claimed);
			flow.destroy();
			return claimed;
		});
		expect(pages).toEqual(["0", "1"]);
	});

	test("does not offer the content of a parallel flow", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			const { FragmentFlow } = await import("/src/fragmentation/fragment-flow.js");
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");

			const note = document.createElement("div");
			note.innerHTML = "<section><b style=\"display:block;height:20px\"></b></section>";
			document.body.append(note);
			const offered = [];
			class Notes extends LayoutHandler {
				#flow = new FragmentFlow(this.context, {
					extractChildren: () => {
						const node = new DOMLayoutNode(note);
						node.context = this.context;
						return { children: [node], pushForward: [] };
					},
					compose: () => {},
				});
				getFlow() {
					return this.#flow;
				}
				claimChild({ child }) {
					if (child.element) offered.push(child.element.localName);
					return child.element?.localName === "b";
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<p>main</p>";
			const flow = new Fragmenter(template.content, { width: 200, height: 120, handlers: [Notes] });
			const [fragment] = flow.flow().fragments;
			const noteBlockSize = fragment.flowFragments[0].fragment.blockSize;
			flow.destroy();
			note.remove();
			return { offered: [...new Set(offered)], noteBlockSize };
		});
		expect(result).toEqual({ offered: ["p"], noteBlockSize: 20 });
	});

	test("layoutChild() lays out and resumes an offered child without recording claims", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const seen = {};
			class Measure extends LayoutHandler {
				claimChild({ child, layoutChild }) {
					if (child.element.localName === "b") return true;
					if (child.element.localName !== "section") return false;
					const space = new ConstraintSpace({
						availableInlineSize: 200, availableBlockSize: 50, fragmentainerBlockSize: 50, fragmentationType: "page",
					});
					const first = layoutChild(child, space);
					const second = layoutChild(child, space, first.breakToken);
					seen.sizes = [first.fragment.blockSize, second.fragment.blockSize];
					return false;
				}
			}
			class Bold extends LayoutHandler {
				claimChild({ child }) {
					return child.element.localName === "b";
				}
				afterFragmentLayout({ claims }) {
					seen.claims = claims.map(({ child, edges }) => [child.element.localName, edges.blockStart]);
				}
			}
			const template = document.createElement("template");
			template.innerHTML = `<section style="padding-top:5px">
				<b style="display:block;height:20px"></b>
				<p style="height:30px;margin:0"></p><p style="height:30px;margin:0"></p>
			</section>`;
			const flow = new Fragmenter(template.content, { width: 200, height: 120, handlers: [Bold, Measure] });
			flow.flow();
			flow.destroy();
			return seen;
		});
		expect(result).toEqual({ sizes: [50, 15], claims: [["b", 5]] });
	});

	test("layoutChild() does not offer the calling handler the boxes inside", async ({ page }) => {
		const size = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler, ConstraintSpace } = await import("/src/index.js");
			let blockSize;
			class ClaimAll extends LayoutHandler {
				claimChild() {
					return true;
				}
				afterFragmentLayout({ claims, layoutChild }) {
					const space = new ConstraintSpace({ availableInlineSize: 200, fragmentationType: "none" });
					blockSize = layoutChild(claims[0].child, space).fragment.blockSize;
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<section><div style=\"height:50px\"></div></section>";
			const flow = new Fragmenter(template.content, { width: 200, height: 300, handlers: [ClaimAll] });
			flow.flow();
			flow.destroy();
			return blockSize;
		});
		expect(size).toBe(50);
	});

	test("leaves a container empty when all its content is claimed", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			class Claim extends LayoutHandler {
				claimChild({ child }) {
					return child.element?.localName === "figure";
				}
			}
			const figure = "<figure style=\"height:20px;margin:0\"></figure>";
			const template = document.createElement("template");
			template.innerHTML = `<section><div>${figure}</div></section>
				<table style="border-spacing:0"><tbody><tr><td style="padding:0">${figure}</td></tr></tbody></table>`;
			const flow = new Fragmenter(template.content, { width: 200, height: 300, handlers: [Claim] });
			const [element] = flow;
			const { blockSize } = flow.fragments[0];
			flow.destroy();
			return { containers: element.querySelectorAll("div, td").length, figures: element.querySelectorAll("figure").length, blockSize };
		});
		expect(result).toEqual({ containers: 2, figures: 0, blockSize: 0 });
	});

	test("reads computed values through styleMap", async ({ page }) => {
		const values = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			let values;
			class Read extends LayoutHandler {
				claimChild({ child: { styleMap } }) {
					values = [String(styleMap.get("display")), styleMap.get("--missing")];
					return false;
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<div style=\"display:flow-root\"></div>";
			const flow = new Fragmenter(template.content, { width: 200, height: 120, handlers: [Read] });
			flow.flow();
			flow.destroy();
			return values;
		});
		expect(values).toEqual(["flow-root", null]);
	});
});

test.describe("Handler reservations and composeFragment", () => {
	test("treats omitted and null reservations as zero", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class Omitted extends LayoutHandler {
				beforeFragmentLayout() {
					return null;
				}
				afterFragmentLayout() {
					return { reserved: { blockEnd: null } };
				}
			}
			class Partial extends LayoutHandler {
				beforeFragmentLayout() {
					return { reserved: { blockStart: 20 } };
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<div style=\"height:100px;margin:0\"></div>";
			const flow = new Fragmenter(template.content, {
				width: 300,
				height: 100,
				handlers: [Omitted, Partial],
			});
			const fragments = flow.flow().fragments;
			flow.destroy();
			return fragments.map((fragment) => fragment.blockSize);
		});
		expect(result).toEqual([80, 20]);
	});

	test("supports symmetric block-start and block-end reservations in afterFragmentLayout", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class Symmetric extends LayoutHandler {
				afterFragmentLayout() {
					return { reserved: { blockStart: 15, blockEnd: 25 } };
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<div style=\"height:100px;margin:0\"></div>";
			const flow = new Fragmenter(template.content, {
				width: 300,
				height: 100,
				handlers: [Symmetric],
			});
			const fragments = flow.flow().fragments;
			flow.destroy();
			return fragments.map((f) => f.blockSize);
		});
		expect(result).toEqual([60, 40]);
	});

	test("rejects negative and non-finite amounts naming handler, hook and field", async ({ page }) => {
		const messages = await page.evaluate(async () => {
			const { HandlerRegistry } = await import("/src/handlers/registry.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			class Negative extends LayoutHandler {
				beforeFragmentLayout() {
					return { reserved: { blockEnd: -1 } };
				}
			}
			class Infinite extends LayoutHandler {
				afterFragmentLayout() {
					return { reserved: { blockEnd: Infinity } };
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
				errorOf(() => new HandlerRegistry([Negative]).beforeFragmentLayout({})),
				errorOf(() => new HandlerRegistry([Infinite]).afterFragmentLayout({})),
			];
		});
		expect(messages[0]).toBe("RangeError: Negative.beforeFragmentLayout() returned an invalid reserved.blockEnd: -1");
		expect(messages[1]).toBe(
			"RangeError: Infinite.afterFragmentLayout() returned an invalid reserved.blockEnd: Infinity",
		);
	});

	test("fragment layout hooks receive the resolver's constraints", async ({ page }) => {
		const seen = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler, PageResolver } = await import("/src/index.js");
			const seen = [];
			class Probe extends LayoutHandler {
				beforeFragmentLayout({ constraints }) {
					seen.push(["before", constraints.pageIndex, constraints.isLeft]);
				}
				afterFragmentLayout({ constraints }) {
					seen.push(["after", constraints.pageIndex, constraints.isLeft]);
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<div style=\"height:80px\"></div>".repeat(2);
			const resolver = new PageResolver([], { width: 200, height: 100 });
			const flow = new Fragmenter(template.content, { resolver, handlers: [Probe] });
			flow.flow();
			flow.destroy();
			return seen;
		});
		expect(seen).toEqual([["before", 0, false], ["after", 0, false], ["before", 1, true], ["after", 1, true]]);
	});

	test("composes main content below the block-start space reserved on each page", async ({ page }) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			class Header extends LayoutHandler {
				beforeFragmentLayout() {
					return { reserved: { blockStart: 20 } };
				}
				afterFragmentLayout() {
					return { reserved: { blockStart: 10, blockEnd: 10 } };
				}
				composeFragment({ element }) {
					const header = document.createElement("header");
					header.style.cssText = "position:absolute;inset-block-start:0;height:30px";
					element.style.position = "relative";
					element.append(header);
				}
			}
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("body { margin: 0; } p { height: 40px; margin: 0; }");
			const template = document.createElement("template");
			template.innerHTML = "<p></p>".repeat(3);
			const flow = new Fragmenter(template.content, {
				width: 200, height: 120, styles: [sheet], handlers: [Header],
			});
			const tops = [...flow].map((element) => {
				document.body.append(element);
				const origin = element.getBoundingClientRect().top;
				const boxes = [...element.querySelectorAll("header, p")];
				return boxes.map((box) => box.getBoundingClientRect().top - origin);
			});
			flow.destroy();
			return tops;
		});
		expect(pages).toEqual([[30, 70, 0], [30, 0]]);
	});

	test("runs composeFragment, FragmentFlow.compose, then afterCompose and skips composeFragment on blank pages", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { FragmentFlow } = await import("/src/fragmentation/fragment-flow.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");

			const calls = [];
			let attempt = 0;
			class First extends LayoutHandler {
				#flow = new FragmentFlow(this.context, {
					getMaxBlockSize: () => 10,
					extractChildren: () => ({ children: [], pushForward: [] }),
					compose: () => calls.push("flow-compose"),
				});
				getFlow() {
					return this.#flow;
				}
				beforeFragmentLayout() {
					return { data: { seed: 42 } };
				}
				afterFragmentLayout({ data }) {
					const current = attempt++;
					return { reserved: { blockEnd: 10 }, data: { seed: data.seed, attempt: current } };
				}
				composeFragment({ fragment, data }) {
					calls.push(`first-compose:${fragment.isBlank}:${data?.attempt}`);
				}
				afterCompose({ fragment }) {
					calls.push(`first-after:${fragment.isBlank}`);
				}
			}
			class Second extends LayoutHandler {
				composeFragment({ fragment }) {
					calls.push(`second-compose:${fragment.isBlank}`);
				}
				afterCompose({ fragment }) {
					calls.push(`second-after:${fragment.isBlank}`);
				}
			}
			const template = document.createElement("template");
			template.innerHTML = `<div style="height:40px;margin:0"></div>
				<div style="height:40px;margin:0;break-before:right"></div>`;
			const flow = new Fragmenter(template.content, {
				resolver: new PageResolver([], { width: 300, height: 100 }),
				handlers: [First, Second],
			});
			const elements = [...flow];
			flow.destroy();
			return { calls, pages: elements.length };
		});
		expect(result.pages).toBe(3);
		expect(result.calls.slice(0, 5)).toEqual([
			"first-compose:false:1",
			"second-compose:false",
			"flow-compose",
			"first-after:false",
			"second-after:false",
		]);
		expect(result.calls.slice(5, 7)).toEqual([
			"first-after:true",
			"second-after:true",
		]);
	});
});

test.describe("Stateless cross-page deferral (breakData + hasPending)", () => {
	test("carries breakData across normal and blank pages, drains trailing pages, and supports reflow", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");

			class QueueDefer extends LayoutHandler {
				beforeFragmentLayout({ breakData: queue = [] }) {
					return { data: queue };
				}
				claimChild({ child }) {
					return child.element?.hasAttribute("data-defer") ?? false;
				}
				afterFragmentLayout({ claims, data }) {
					const queue = [...data, ...claims.map(({ child }) => child.element.id)];
					const placed = queue.length > 0 ? [queue.shift()] : [];
					return { data: placed, breakData: queue, hasPending: queue.length > 0 };
				}
				composeFragment({ element, data: placed }) {
					if (placed.length) element.dataset.placed = placed.join(",");
				}
			}
			const template = document.createElement("template");
			template.innerHTML = `<div id="f1" data-defer style="height:20px;margin:0"></div>
				<div id="f2" data-defer style="height:20px;margin:0"></div>
				<div id="f3" data-defer style="height:20px;margin:0"></div>
				<div style="height:20px;margin:0">main</div>`;
			const flow = new Fragmenter(template.content, {
				resolver: new PageResolver([], { width: 300, height: 100 }),
				handlers: [QueueDefer],
			});
			const first = [...flow.flow()].map((el) => el.dataset.placed ?? null);
			const reflowed = [...flow.reflow(1)].map((el) => el.dataset.placed ?? null);
			flow.destroy();
			return { first, reflowed };
		});
		expect(result.first).toEqual(["f1", "f2", "f3"]);
		expect(result.reflowed).toEqual(["f2", "f3"]);
	});

	test("carries breakData across an inserted blank page without calling composeFragment", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");

			const composed = [];
			class BlankCarry extends LayoutHandler {
				beforeFragmentLayout({ breakData, breakToken }) {
					if (!breakToken) return { breakData: "deferred", hasPending: true };
					return { data: breakData };
				}
				composeFragment({ element, data }) {
					composed.push({ index: element.fragmentIndex, data });
				}
			}
			const template = document.createElement("template");
			template.innerHTML = `<div style="height:40px;margin:0">A</div>
				<div style="height:40px;margin:0;break-before:right">B</div>`;
			const flow = new Fragmenter(template.content, {
				resolver: new PageResolver([], { width: 300, height: 100 }),
				handlers: [BlankCarry],
			});
			const elements = [...flow.flow()];
			flow.destroy();
			return { pages: elements.length, composed };
		});
		expect(result.pages).toBe(3);
		expect(result.composed).toEqual([
			{ index: 0, data: undefined },
			{ index: 2, data: "deferred" },
		]);
	});

	test("drains a long queue, then stops when what is left never fits", async ({ page }) => {
		const placed = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");

			class Queue extends LayoutHandler {
				beforeFragmentLayout({ breakData: queue = [1, 2, 3, 4, 5, 6, 7, 8, 1000] }) {
					const data = queue.filter((size, i) => i === 0 && size < 100);
					const breakData = queue.slice(data.length);
					return { data, breakData, hasPending: breakData.length > 0 };
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<p>main</p>";
			const flow = new Fragmenter(template.content, { width: 200, height: 100, handlers: [Queue] });
			for (let i = 0; i < 30 && !flow.next().done; i++);
			const { fragments, handlers } = flow;
			const placed = fragments.map((fragment) => fragment.handlerPlacements.get(handlers.get(Queue)).data);
			flow.destroy();
			return placed;
		});
		expect(placed).toEqual([[1], [2], [3], [4], [5], [6], [7], [8], [], [], [], [], []]);
	});

	test("stops when a pending handler keeps a forced break from being reached", async ({ page }) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");

			class ReserveAll extends LayoutHandler {
				beforeFragmentLayout({ breakToken }) {
					return breakToken && { reserved: { blockStart: 100 }, data: {}, hasPending: true };
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<p>one</p><p style=\"break-before:page\">two</p>";
			const flow = new Fragmenter(template.content, { width: 200, height: 100, handlers: [ReserveAll] });
			for (let i = 0; i < 30 && !flow.next().done; i++);
			const { length } = flow.fragments;
			flow.destroy();
			return length;
		});
		expect(pages).toBe(6);
	});
});

test.describe("Pages after the end of the main flow", () => {
	test("pass a complete break token and lay out the parallel flow when handlers reserve every page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			const { FragmentFlow } = await import("/src/fragmentation/fragment-flow.js");
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");

			const note = document.createElement("div");
			note.innerHTML = "<p style=\"height:60px;margin:0\"></p>".repeat(3);
			document.body.append(note);
			const tokens = [];
			class Notes extends LayoutHandler {
				#flow = new FragmentFlow(this.context, {
					getMaxBlockSize: ({ breakToken }) => (breakToken?.isComplete ? 120 : 60),
					extractChildren: () => {
						const node = new DOMLayoutNode(note);
						node.context = this.context;
						return { children: [node], pushForward: [] };
					},
					compose: () => {},
				});
				getFlow() {
					return this.#flow;
				}
				beforeFragmentLayout({ breakToken }) {
					const boundary = this.context.sourceOrder.boundary(breakToken);
					tokens.push(breakToken && [breakToken.isComplete, boundary.isAtOrAfter(main)]);
					return breakToken ? { reserved: { blockStart: 120 } } : null;
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<p>main</p>";
			const main = template.content.firstElementChild;
			const flow = new Fragmenter(template.content, { width: 200, height: 120, handlers: [Notes] });
			const sizes = flow.flow().fragments.map(({ flowFragments }) => flowFragments[0].fragment.blockSize);
			flow.destroy();
			note.remove();
			return { tokens, sizes };
		});
		expect(result).toEqual({ tokens: [null, [true, false]], sizes: [60, 120] });
	});
});

test.describe("HandlerList and per-flow options.handlers", () => {
	test("wraps assigned arrays into HandlerList and supports register/unregister/resolve", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler, HandlerList } = await import("/src/index.js");

			class A extends LayoutHandler {}
			class B extends LayoutHandler {}
			class C extends LayoutHandler {}
			class D extends LayoutHandler {}

			const original = Fragmenter.handlers;
			try {
				Fragmenter.handlers = [A, B];
				const isHandlerList = Fragmenter.handlers instanceof HandlerList;
				Fragmenter.handlers.register(C, { before: B });
				const afterBefore = Fragmenter.handlers.map((h) => h.name);
				Fragmenter.handlers.register(D, { replace: A });
				const afterReplace = Fragmenter.handlers.map((h) => h.name);
				Fragmenter.handlers.unregister(C);
				const afterUnregister = Fragmenter.handlers.map((h) => h.name);

				const appended = HandlerList.resolve(Fragmenter.handlers, [A]).map((h) => h.name);
				const custom = HandlerList.resolve(Fragmenter.handlers, (list) => {
					list.register(C, { after: D });
					return list;
				}).map((h) => h.name);

				return { isHandlerList, afterBefore, afterReplace, afterUnregister, appended, custom };
			} finally {
				Fragmenter.handlers = original;
			}
		});
		expect(result).toEqual({
			isHandlerList: true,
			afterBefore: ["A", "C", "B"],
			afterReplace: ["D", "C", "B"],
			afterUnregister: ["D", "B"],
			appended: ["D", "B", "A"],
			custom: ["D", "C", "B"],
		});
	});

	test("leaves the list unchanged when the target of a move is not registered", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { LayoutHandler, HandlerList } = await import("/src/index.js");
			class A extends LayoutHandler {}
			class B extends LayoutHandler {}
			class Missing extends LayoutHandler {}
			return ["before", "after", "replace"].map((position) => {
				const list = new HandlerList(A, B);
				try {
					list.register(A, { [position]: Missing });
					return "registered";
				} catch {
					return list.map((Cls) => Cls.name).join();
				}
			});
		});
		expect(result).toEqual(["A,B", "A,B", "A,B"]);
	});
});

test.describe("Rules from appendRules()", () => {
	test("win over author body rules and keep :scope to the composed element", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");

			let measured;
			class Rules extends LayoutHandler {
				appendRules({ rules }) {
					rules.push(
						":host(content-measure) > slot { margin-top: 30px; }",
						":scope { padding-top: 40px; }",
					);
				}
				afterMeasure({ root }) {
					const { marginTop, paddingTop } = getComputedStyle(root);
					measured = { marginTop, paddingTop };
				}
			}
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("@page { size: 300px 200px; margin: 0; } body { margin: 0; }");
			const template = document.createElement("template");
			template.innerHTML = "<p>x</p>";
			const flow = new Fragmenter(template.content, { styles: [sheet], handlers: [Rules] });
			const [element] = [...flow];
			document.body.append(element);
			const composed = getComputedStyle(element).paddingTop;
			element.remove();
			flow.destroy();
			return { measured, composed };
		});
		expect(result).toEqual({
			measured: { marginTop: "30px", paddingTop: "0px" },
			composed: "40px",
		});
	});
});

test.describe("FlowContext primitives (setLiveProperty + addStyleSheet)", () => {
	test("isolates setLiveProperty across two concurrent flows and patches live containers", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");

			class LiveProp extends LayoutHandler {
				afterPass() {
					return null;
				}
			}
			const make = () => {
				const t = document.createElement("template");
				t.innerHTML = "<p>hello</p>";
				return new Fragmenter(t.content, { width: 200, height: 100, handlers: [LiveProp] });
			};
			const f1 = make();
			const f2 = make();
			const [el1] = [...f1];
			const [el2] = [...f2];
			f1.handlers.get(LiveProp).context.setLiveProperty("--test-val", "one");
			f2.handlers.get(LiveProp).context.setLiveProperty("--test-val", "two");
			const out = {
				v1: el1.style.getPropertyValue("--test-val"),
				v2: el2.style.getPropertyValue("--test-val"),
			};
			f1.handlers.get(LiveProp).context.setLiveProperty("--test-val", null);
			out.v1Cleared = el1.style.getPropertyValue("--test-val");
			out.v2Kept = el2.style.getPropertyValue("--test-val");
			f1.destroy();
			f2.destroy();
			return out;
		});
		expect(result).toEqual({ v1: "one", v2: "two", v1Cleared: "", v2Kept: "two" });
	});

	test("includes addStyleSheet sheets in the composite stylesheet", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");

			class ExtraSheet extends LayoutHandler {
				afterMeasure() {
					const s = new CSSStyleSheet();
					s.replaceSync(".from-handler { color: rgb(1, 2, 3); }");
					this.context.addStyleSheet(s);
				}
			}
			const t = document.createElement("template");
			t.innerHTML = "<p class=\"from-handler\">hi</p>";
			const flow = new Fragmenter(t.content, { width: 200, height: 100, handlers: [ExtraSheet] });
			const [el] = [...flow];
			document.body.appendChild(el);
			const color = getComputedStyle(el.querySelector(".from-handler")).color;
			el.remove();
			flow.destroy();
			return color;
		});
		expect(result).toBe("rgb(1, 2, 3)");
	});

	test("adds, refreshes and removes a handler's sheet at the next composition", async ({ page }) => {
		const colors = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			let context;
			class ExtraSheet extends LayoutHandler {
				init() {
					context = this.context;
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<p>hi</p>";
			const flow = new Fragmenter(template.content, { width: 200, height: 100, handlers: [ExtraSheet] });
			const colorOf = ([element]) => {
				document.body.append(element);
				const { color } = getComputedStyle(element.querySelector("p"));
				element.remove();
				return color;
			};
			const colors = [colorOf([...flow.flow()])];
			sheet.replaceSync("p { color: rgb(1, 1, 1); }");
			context.addStyleSheet(sheet);
			colors.push(colorOf([...flow.reflow(0)]));
			sheet.replaceSync("p { color: rgb(2, 2, 2); }");
			context.addStyleSheet(sheet);
			colors.push(colorOf([...flow.reflow(0)]));
			context.removeStyleSheet(sheet);
			colors.push(colorOf([...flow.reflow(0)]));
			flow.destroy();
			return colors;
		});
		expect(colors).toEqual(["rgb(0, 0, 0)", "rgb(1, 1, 1)", "rgb(2, 2, 2)", "rgb(0, 0, 0)"]);
	});
});

test.describe("Source restoration and SourceStamps", () => {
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

	test("unwinds SourceStamps LIFO after restoreContent and preserves author edits", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");

			const order = [];
			class Stamper extends LayoutHandler {
				prepareContent({ content }) {
					const target = content.querySelector("#target");
					const edited = content.querySelector("#edited");
					const swap = content.querySelector("#swap");
					this.stamps.setStyle(target, "color", "red");
					this.stamps.setAttribute(target, "data-stamped", "yes");
					this.stamps.setAttribute(edited, "data-edit", "engine");
					edited.setAttribute("data-edit", "author");
					const placeholder = document.createElement("span");
					placeholder.id = "ph";
					this.stamps.replaceNode(swap, placeholder);
					const added = document.createElement("i");
					added.id = "added";
					content.appendChild(added);
					this.stamps.trackInserted(added);
				}
				restoreContent({ content }) {
					order.push(content.querySelector("#added") ? "before-stamps" : "after-stamps");
				}
			}
			const t = document.createElement("template");
			t.innerHTML = "<p id=\"target\">T</p><p id=\"edited\">E</p><div id=\"swap\">S</div>";
			const flow = new Fragmenter(t.content, { width: 300, height: 100, handlers: [Stamper] });
			[...flow];
			flow.destroy();
			const content = flow.contentRoot;
			return {
				order,
				hasStyle: content.querySelector("#target").hasAttribute("style"),
				hasStamped: content.querySelector("#target").hasAttribute("data-stamped"),
				editedVal: content.querySelector("#edited").getAttribute("data-edit"),
				swapBack: content.querySelector("#swap") !== null && content.querySelector("#ph") === null,
				addedRemoved: content.querySelector("#added") === null,
			};
		});
		expect(result).toEqual({
			order: ["before-stamps"],
			hasStyle: false,
			hasStamped: false,
			editedVal: "author",
			swapBack: true,
			addedRemoved: true,
		});
	});

	test("restores the longhands a stamped shorthand replaced", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { SourceStamps } = await import("/src/index.js");
			const content = document.createElement("div");
			content.innerHTML = `<p style="margin-top: 5px !important;"></p>
				<p style="margin-top: 5px;"></p>`;
			const [stamped, edited] = content.children;
			const stamps = new SourceStamps();
			stamps.setStyle(stamped, "margin", "10px");
			stamps.setStyle(edited, "margin", "10px");
			edited.style.color = "red";
			stamps.restore(content);
			return [stamped, edited].map((element) => element.style.cssText);
		});
		expect(result).toEqual(["margin-top: 5px !important;", "color: red; margin-top: 5px;"]);
	});

	test("removes a materialized pseudo-element that a handler had replaced", async ({ page }) => {
		const restored = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");

			class ReplacePseudo extends LayoutHandler {
				beforeMeasure({ root }) {
					const pseudo = root.querySelector("frag-pseudo");
					this.stamps.replaceNode(pseudo, document.createElement("b"));
				}
			}
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("p::before { content: \"X\"; }");
			const template = document.createElement("template");
			template.innerHTML = "<p>one</p>";
			const flow = new Fragmenter(template.content, {
				width: 200, height: 100, styles: [sheet], handlers: [ReplacePseudo],
			});
			flow.flow();
			flow.destroy();
			return flow.contentRoot.firstElementChild.outerHTML;
		});
		expect(restored).toBe("<p>one</p>");
	});
});

test.describe("Measurement release", () => {
	test("releases FragmentFlow once per attachment across completion, early exit, rebuild and destruction", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { FragmentFlow } = await import("/src/fragmentation/fragment-flow.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");

			let releases = 0;
			class Probe extends LayoutHandler {
				#flow = new FragmentFlow(this.context, {
					releaseMeasurement() {
						releases++;
					},
				});
				getFlow() {
					return this.#flow;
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
				afterPass() {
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
				afterPass() {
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
				afterPass() {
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
