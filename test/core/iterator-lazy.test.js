import { test, expect } from "../browser-fixture.js";

test("flow and reflow return fragmented content in the same fragmentation context", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, FragmentedFlow, FragmentationContext } = await import("/src/index.js");
		const api = await import("/src/fragmentation.js");
		const source = document.createElement("article");
		source.innerHTML = "<p style='margin:0;height:80px'>A</p><p style='margin:0;height:80px'>B</p>";
		const fragmenter = new Fragmenter(source, { width: 200, height: 80 });
		const flow = fragmenter.flow({ start: 1 });
		const first = flow.fragmentAt(0);
		const located = flow.locate(fragmenter.contentRoot.querySelector("p")).map(({ index }) => index);
		const pages = [...flow].map((page) => page.textContent);
		const updated = fragmenter.reflow(1);
		const result = {
			exports: api.FragmentedFlow === FragmentedFlow && FragmentationContext === FragmentedFlow,
			flows: flow instanceof FragmentedFlow && updated instanceof FragmentedFlow,
			retained: fragmenter.fragmentAt(0) === first,
			located,
			pages,
			updated: [...updated].map((page) => page.textContent),
			continuation: updated.continuation,
		};
		fragmenter.destroy();
		return result;
	});
	expect(result).toEqual({
		exports: true, flows: true, retained: true, located: [0],
		pages: ["B"], updated: ["B"], continuation: { fragmentainerIndex: 2, blockOffset: 0 },
	});
});

test("a flow retains its continuation when the fragmenter lays out more content", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const source = document.createElement("article");
		source.innerHTML = '<div style="height: 30px"></div>';
		const fragmenter = new Fragmenter(source, {
			width: 200, height: 100, continuation: { fragmentainerIndex: 5, blockOffset: 40 },
		});
		const first = fragmenter.flow();
		const initial = fragmenter.continuation;
		fragmenter.contentRoot.querySelector("article").append(source.firstChild.cloneNode());
		const second = fragmenter.reflow(5, { rebuild: true });
		const updated = fragmenter.continuation;
		fragmenter.destroy();
		return { initial, first: first.continuation, updated, second: second.continuation };
	});
	expect(result.initial).toEqual({ fragmentainerIndex: 5, blockOffset: 70 });
	expect(result.first).toEqual(result.initial);
	expect(result.updated).toEqual({ fragmentainerIndex: 6, blockOffset: 0 });
	expect(result.second).toEqual(result.updated);
});

test("flows compose on demand and become invalid after reflow or destruction", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const { LayoutHandler } = await import("/src/handlers.js");
		let composed = 0;
		class Probe extends LayoutHandler { afterRender() { composed++; } }
		const handlers = Fragmenter.handlers;
		Fragmenter.handlers = [...handlers, Probe];
		const template = document.createElement("template");
		template.innerHTML = "<p style='margin:0;height:80px'>x</p>".repeat(4);
		const flow = new Fragmenter(template.content, { width: 200, height: 80 });
		try {
			const context = flow.flow();
			const before = composed;
			const first = context.next().value;
			const afterFirst = composed;
			const second = context.next().value;
			const afterSecond = composed;
			const suffix = flow.reflow(1);
			const errors = [];
			try { context.next(); } catch (error) { errors.push(error.name); }
			const beforeSuffix = composed;
			const index = suffix.next().value.fragmentIndex;
			flow.destroy();
			try { suffix.next(); } catch (error) { errors.push(error.name); }
			return { before, afterFirst, afterSecond, beforeSuffix, index, errors, different: first !== second };
		} finally { flow.destroy(); Fragmenter.handlers = handlers; }
	});
	expect(result).toEqual({ before: 0, afterFirst: 1, afterSecond: 2, beforeSuffix: 2, index: 1, errors: ["AbortError", "AbortError"], different: true });
});

test("lazy ranges retain absolute indexes and stop without repeated composition", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const source = document.createElement("template");
		source.innerHTML = "<p style='margin:0;height:80px'>x</p>".repeat(4);
		const flow = new Fragmenter(source.content, { width: 200, height: 80, continuation: { fragmentainerIndex: 5, blockOffset: 0 } });
		try {
			const context = flow.flow({ start: 1, stop: 3 });
			return { indexes: [...context].map((element) => element.fragmentIndex), count: context.fragmentainerCount, done: context.next().done };
		} finally { flow.destroy(); }
	});
	expect(result).toEqual({ indexes: [6, 7], count: 4, done: true });
});
