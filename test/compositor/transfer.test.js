import { test, expect } from "../browser-fixture.js";

test("a reflow resolves retained fragmentainers without rendering them", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, LayoutHandler } = await import("/src/index.js");
		const events = [];
		class Carry extends LayoutHandler {
			resolveFragmentainerData({ fragmentainer }) {
				events.push(`resolve ${fragmentainer.index}`);
				return { data: fragmentainer.index };
			}
			afterRender({ data }) {
				events.push(`render ${data}`);
			}
		}
		const source = document.createElement("section");
		source.innerHTML = '<div style="height: 100px"></div>'.repeat(3);
		const flow = new Fragmenter(source, { width: 200, height: 100, handlers: [Carry] });
		flow.flow();
		flow.reflow(2).next();
		flow.destroy();
		return events;
	});
	expect(result).toEqual(["resolve 0", "resolve 1", "resolve 2", "render 2"]);
});

test("resolveFragmentainerData() runs before the content is resolved", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, LayoutHandler } = await import("/src/index.js");
		class Reader extends LayoutHandler {
			resolveFragmentainerData({ fragmentainer }) {
				return { data: fragmentainer.content };
			}
			afterRender({ element, fragmentainer, data }) {
				element.contents = [data, fragmentainer.content !== null];
			}
		}
		const source = document.createElement("section");
		source.innerHTML = "<p>body</p>";
		const flow = new Fragmenter(source, { width: 200, height: 100, handlers: [Reader] });
		const { contents } = flow.next().value;
		flow.destroy();
		return contents;
	});
	expect(result).toEqual([null, true]);
});

test("layoutChangedFrom reports fragmentainers invalidated by a resolveFragmentainerData() handler", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, LayoutHandler } = await import("/src/index.js");
		class ResolvedCounter extends LayoutHandler {
			#pass = 0;
			init() {
				this.context.registerLayoutPass(2);
			}
			afterLayoutPass({ fragments }) {
				if (this.#pass > 0) return null;
				this.#pass++;
				const first = fragments[0].childFragments[0].node.element;
				return { invalidate: [first] };
			}
			resolveFragmentainerData({ fragmentainer }) {
				return { data: `${this.#pass}:${fragmentainer.index}` };
			}
			afterRender({ element, data }) {
				element.dataset.resolved = data;
			}
		}
		const source = document.createElement("section");
		source.innerHTML = '<div style="height: 100px"></div>'.repeat(2);
		const flow = new Fragmenter(source, { width: 200, height: 100, handlers: [ResolvedCounter] });
		const streamed = [...flow].map((el) => el.dataset.resolved);
		const changedFrom = flow.layoutChangedFrom;
		const recomposed = [...flow.flow({ start: changedFrom })].map((el) => el.dataset.resolved);
		flow.destroy();
		return { streamed, changedFrom, recomposed };
	});
	expect(result).toEqual({
		streamed: ["0:0", "1:1"],
		changedFrom: 0,
		recomposed: ["1:0", "1:1"],
	});
});

test("layoutChangedFrom ignores fresh placement arrays until the elements change order", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, LayoutHandler } = await import("/src/index.js");
		class Notes extends LayoutHandler {
			init() {
				this.context.registerLayoutPass(1);
			}
			beforeLayout({ breakToken }) {
				const placed = [...notes];
				if (breakToken && fragmenter.layoutPass) placed.reverse();
				return { placed };
			}
			afterLayoutPass({ pass }) {
				if (pass === 0) return { invalidate: pages, recompose: false };
			}
			renderFragment({ element, placed }) {
				element.append(...placed.map((note) => note.textContent));
			}
		}
		const source = document.createElement("section");
		source.innerHTML = "<aside hidden>A</aside><aside hidden>B</aside>" + '<div style="height: 100px"></div>'.repeat(3);
		const fragmenter = new Fragmenter(source, { width: 200, height: 100, handlers: [Notes] });
		const notes = fragmenter.contentRoot.querySelectorAll("aside");
		const pages = [...fragmenter.contentRoot.querySelectorAll("div")].slice(0, 2);
		const streamed = [...fragmenter].map((element) => element.textContent);
		const changed = fragmenter.layoutChangedFrom;
		const settled = [...fragmenter.flow()].map((element) => element.textContent);
		fragmenter.destroy();
		return { streamed, changed, settled };
	});
	expect(result).toEqual({ streamed: ["AB", "AB", "AB"], changed: 1, settled: ["AB", "BA", "AB"] });
});

test("a handler that updates fragmentainers in place still reports a moved break", async ({ page }) => {
	const changed = await page.evaluate(async () => {
		const { Fragmenter, LayoutHandler } = await import("/src/index.js");
		class Reference extends LayoutHandler {
			init() {
				this.context.registerLayoutPass(2);
			}
			afterLayoutPass({ pass, fragments }) {
				if (pass > 0) return null;
				const [first, second] = fragments.map((fragment) => fragment.childFragments[0].node.element);
				second.style.height = "80px";
				return { invalidate: [first, second], recompose: false };
			}
			resolveFragmentainerData({ fragmentainer }) {
				return { data: fragmentainer.index };
			}
		}
		const source = document.createElement("template");
		source.innerHTML = '<div style="height: 50px"></div>'.repeat(6);
		const flow = new Fragmenter(source.content, { width: 200, height: 100, handlers: [Reference] });
		Array.from(flow);
		const from = flow.layoutChangedFrom;
		flow.destroy();
		return from;
	});
	expect(changed).toBe(1);
});
