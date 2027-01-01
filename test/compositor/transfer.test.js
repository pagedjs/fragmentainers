import { test, expect } from "../browser-fixture.js";

test("a transferred fragmentainer builds against a separate source without composing its predecessors", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor } = await import("/src/index.js");
		const source = document.createElement("section");
		source.innerHTML = '<p id="intro"><em>one<br>two<br>three<br>four<br>five<br>six</em></p>';
		const styles = new CSSStyleSheet();
		styles.replaceSync("p { margin: 0; font: 16px/20px monospace; } #intro { color: tomato; }");
		const flow = new Fragmenter(source, { width: 160, height: 40, styles: [styles] });
		const tree = JSON.parse(JSON.stringify(flow.flow()));
		flow.destroy();

		const compositor = new Compositor(source, tree, { styles: [styles] });
		const container = compositor.compose(compositor.length - 1);
		const repeated = compositor.compose(compositor.fragmentainers.at(-1)).isEqualNode(container);
		document.body.append(container);
		const p = container.querySelector("p");
		const first = compositor.compose(0);
		const second = compositor.compose(1);
		const info = {
			index: container.fragmentIndex,
			text: p.textContent,
			color: getComputedStyle(p).color,
			mapped: compositor.cloneMap.get(p) === source.firstChild,
			ids: [first.querySelector("p").getAttribute("aria-owns"), second.querySelector("p").id, p.id],
			repeated,
			empty: flow.fragments.length === 0 && !document.querySelector("content-measure"),
		};
		compositor.destroy();
		info.released = !document.adoptedStyleSheets.includes(styles);
		return info;
	});
	expect(result).toEqual({
		index: 2, text: "fivesix", color: "rgb(255, 99, 71)", mapped: true,
		ids: ["intro~2", "intro~2", "intro~3"], repeated: true, empty: true, released: true,
	});
});

test("replays generated text, sibling matches and counter resets after source restoration", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor } = await import("/src/index.js");
		const template = document.createElement("template");
		template.innerHTML = '<section id="s"><p>A</p><p>B</p><p>C</p></section>';
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			section { counter-reset: n; }
			p { margin: 0; height: 32px; counter-increment: n; }
			p + p { color: green; }
			p::before { content: counter(n) ". "; }
			p::after { content: "!"; }
		`);
		const styles = [sheet];
		const flow = new Fragmenter(template.content, { width: 120, height: 32, styles });
		const direct = [...flow.flow()].map((el) => el.innerHTML);
		const tree = JSON.parse(JSON.stringify(flow.flow()));
		const source = flow.contentRoot;
		flow.destroy();
		const compositor = new Compositor(source, tree, { styles });
		const pages = compositor.fragmentainers.reverse().map((record) => compositor.compose(record));
		document.body.append(...pages);
		const result = {
			same: pages.map((el) => el.innerHTML).reverse().every((html, i) => html === direct[i]),
			text: pages.map((el) => el.textContent),
			color: getComputedStyle(pages[0].querySelector("p")).color,
			clean: !source.querySelector("frag-pseudo, [data-ref]"),
		};
		compositor.destroy();
		return result;
	});
	expect(result).toEqual({ same: true, text: ["3. C!", "2. B!", "1. A!"], color: "rgb(0, 128, 0)", clean: true });
});

test("JSON preserves the static position of a fixed box first reached on a later page", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor } = await import("/src/index.js");
		const template = document.createElement("template");
		template.innerHTML = "<section>one</section><section><aside>pin</aside>two</section>";
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("section + section { break-before: page; } aside { position: fixed; }");
		const styles = [sheet];
		const fragmenter = new Fragmenter(template.content, { width: 300, height: 200, type: "page", styles });
		const flow = fragmenter.flow();
		const tree = flow.toJSON();
		const parsed = JSON.parse(JSON.stringify({ flow })).flow;
		const direct = [...flow].map((el) => el.innerHTML);
		fragmenter.destroy();
		const compositor = new Compositor(fragmenter.contentRoot, parsed, { styles });
		const restored = [...compositor].map((el) => el.innerHTML);
		compositor.destroy();
		return { offsets: tree.fragmentainers.map((record) => record.fixedBoxes[0].blockStart), direct, restored };
	});
	expect(result.offsets).toEqual([null, 0]);
	expect(result.restored).toEqual(result.direct);
});

test("a blank fragmentainer and a fixed box survive a width change", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor } = await import("/src/index.js");
		const styles = new CSSStyleSheet();
		styles.replaceSync(`
			@page { size: 200px 80px; margin: 0; }
			@page :left { size: 160px 80px; }
			body, p { margin: 0; }
			header { position: fixed; top: 0; }
			p + p { break-before: right; }
		`);
		const source = document.createElement("template");
		source.innerHTML = "<header>fixed</header><p>A</p><p>B</p>";
		const flow = new Fragmenter(source.content, { styles: [styles] });
		const sheetsBefore = document.adoptedStyleSheets.length;
		const tree = JSON.parse(JSON.stringify(flow.flow()));
		const sheetsAfterSerialize = document.adoptedStyleSheets.length;
		flow.destroy();
		const compositor = new Compositor(flow.contentRoot, tree, { styles: [styles] });
		const pages = compositor.fragmentainers.reverse().map((record) => compositor.compose(record));
		const result = {
			pages: pages.map((el) => [
				el.fragmentIndex, el.constraints.contentArea.inlineSize, el.hasAttribute("data-blank-page"), el.textContent,
			]),
			noExtraSheets: sheetsAfterSerialize === sheetsBefore,
			matchedRulesDropped: tree.fragmentainers.every((record) => !("matchedRules" in record.constraints)),
			matchedRuleIndices: tree.fragmentainers.map((record) => record.constraints.matchedRuleIndices),
		};
		compositor.destroy();
		return result;
	});
	expect(result).toEqual({
		pages: [[2, 200, false, "Bfixed"], [1, 160, true, ""], [0, 200, false, "Afixed"]],
		noExtraSheets: true,
		matchedRulesDropped: true,
		matchedRuleIndices: [[0], [0, 1], [0]],
	});
});

for (const hook of ["beforeLayout", "afterLayout"]) {
	test(`${hook} can place a note without data for lookup, rendering and transfer`, async ({ page }) => {
		const result = await page.evaluate(async (hook) => {
			const { Fragmenter, Compositor, LayoutHandler, REMOVED } = await import("/src/index.js");
			const source = document.createElement("section");
			source.innerHTML = "<p>body</p><aside><span>note</span></aside>";
			class Notes extends LayoutHandler {
				static transferId = "notes";
				layoutNode({ node }) {
					if (node.element === note) return REMOVED;
				}
				[hook]() { return { placed: [note] }; }
				renderFragment({ element, placed }) {
					if (placed) element.append("placed " + placed[0].textContent);
				}
			}
			Fragmenter.handlers.register(Notes);
			const fragmenter = new Fragmenter(source, { width: 200, height: 120 });
			const note = fragmenter.contentRoot.querySelector("aside");
			const flow = fragmenter.flow();
			const locations = flow.locate(note.firstChild).map(({ index }) => index);
			const live = flow.next().value.textContent;
			const tree = JSON.parse(JSON.stringify(flow));
			fragmenter.destroy();
			const compositor = new Compositor(source.cloneNode(true), tree, { styles: [] });
			const transferred = compositor.compose(0).textContent;
			compositor.destroy();
			return { locations, live, transferred };
		}, hook);
		expect(result).toEqual({ locations: [0], live: "bodyplaced note", transferred: "bodyplaced note" });
	});
}

test("a parallel flow and a handler placement transfer without their layout queues", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor, LayoutHandler } = await import("/src/index.js");
		const { ParallelFlow } = await import("/src/fragmentation.js");
		const { ElementLayoutNode } = await import("/src/layout.js");
		const note = document.createElement("aside");
		note.textContent = "note";
		document.body.append(note);
		class Notes extends LayoutHandler {
			static transferId = "Notes";
			#note = new ElementLayoutNode(note);
			#flow = new ParallelFlow(this.context, {
				extractChildren: () => ({ children: [this.#note], pushForward: [] }),
			});

			getFlow() {
				return this.#flow;
			}

			afterLayout() {
				return { data: { number: 7 }, placed: [this.#note.element], breakData: this.#note };
			}

			resolveFragmentainerData({ data }) {
				return { data: { number: data.number + 1 } };
			}
		}
		const source = document.createElement("section");
		source.innerHTML = "<p>body</p>";
		const flow = new Fragmenter(source, { width: 200, height: 200, handlers: [Notes] });
		const tree = JSON.parse(JSON.stringify(flow.flow().toJSON({ additionalSources: [note] })));
		flow.destroy();
		note.remove();
		let missingFlowError = null;
		try {
			new Compositor(source, tree, { styles: [], additionalSources: [note] });
		} catch (error) {
			missingFlowError = error.message;
		}
		let placedMatches;
		let placementsPrivate;
		const seen = [];
		const delegate = {
			renderFragment({ element, fragmentainer, data, placed }) {
				seen.push([data.number, fragmentainer.constraints.contentArea.inlineSize]);
				data.number = 99;
				fragmentainer.constraints.contentArea.inlineSize = 0;
				element.append(String(seen.at(-1)[0]));
				placedMatches = placed?.[0] === note;
				placementsPrivate = fragmentainer.handlerPlacements === undefined;
			},
			compose({ element, fragment, cloneMap }) {
				element.append(fragment.build(cloneMap));
			},
		};
		const compositor = new Compositor(source, tree, {
			styles: [],
			handlers: { Notes: delegate },
			additionalSources: [note],
		});
		const container = compositor.compose(0);
		compositor.compose(0);
		const mapped = compositor.cloneMap.get(container.querySelector("aside")) === note;
		compositor.destroy();
		const handlerInstance = new Notes();
		handlerInstance.getFlow().compose = ({ element, fragment, cloneMap }) => element.append(fragment.build(cloneMap));
		const instanceCompositor = new Compositor(source, tree, {
			styles: [],
			handlers: { Notes: handlerInstance },
			additionalSources: [note],
		});
		const instanceContainer = instanceCompositor.compose(0);
		const noOpOnConnected = instanceContainer.onConnected === null;
		const instanceText = instanceContainer.textContent;
		instanceCompositor.destroy();
		return {
			text: container.textContent,
			placedMatches,
			placementsPrivate,
			missingFlowError,
			instanceText,
			noOpOnConnected,
			seen,
			mapped,
		};
	});
	expect(result).toEqual({
		text: "body8note",
		placedMatches: true,
		placementsPrivate: true,
		missingFlowError: "Missing compose() for the parallel flow of Notes",
		instanceText: "bodynote",
		noOpOnConnected: true,
		seen: [[8, 200], [8, 200]],
		mapped: true,
	});
});

test("a split text node transfers across fragmentainer widths", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor } = await import("/src/index.js");
		const p = document.createElement("p");
		p.textContent = Array.from({ length: 100 }, (_, i) => "word" + i).join(" ");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			@page { size: 160px 100px; margin: 0; }
			@page :left { size: 240px 100px; }
			body, p { margin: 0; font: 16px/20px monospace; }
		`);
		const flow = new Fragmenter(p, { styles: [sheet] });
		const tree = JSON.parse(JSON.stringify(flow.flow()));
		flow.destroy();
		const compositor = new Compositor(p, tree, { styles: [sheet] });
		const pages = compositor.fragmentainers.reverse().map((record) => compositor.compose(record));
		return {
			widths: new Set(pages.map((el) => el.constraints.contentArea.inlineSize)).size,
			complete: pages.reverse().map((el) => el.textContent).join(" ").replace(/\s+/g, " ") === p.textContent,
		};
	});
	expect(result).toEqual({ widths: 2, complete: true });
});

test("a source in another order and a delegate for an unknown handler are refused", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor } = await import("/src/index.js");
		const source = document.createElement("section");
		source.innerHTML = "<p>one</p><p>two</p>";
		const flow = new Fragmenter(source, { width: 200, height: 200 });
		const tree = flow.flow().toJSON();
		flow.destroy();
		const reordered = source.cloneNode(true);
		reordered.prepend(reordered.lastChild);
		const errorOf = (...args) => {
			try {
				new Compositor(...args).destroy();
				return null;
			} catch (error) {
				return error.message;
			}
		};
		const compositor = new Compositor(source, tree, { styles: [] });
		const otherFlow = new Fragmenter(source, { width: 200, height: 200 });
		const otherRecord = otherFlow.flow().toJSON().fragmentainers[0];
		otherFlow.destroy();
		const composeErrorOf = (arg) => {
			try {
				compositor.compose(arg);
				return null;
			} catch (error) {
				return error.message;
			}
		};
		const errors = [
			errorOf(source, tree),
			errorOf(reordered, tree, { styles: [] }),
			errorOf(source, tree, { styles: [], handlers: { Missing: {} } }),
			composeErrorOf(99),
			composeErrorOf(otherRecord),
		];
		compositor.destroy();
		return errors;
	});
	expect(result).toEqual([
		"Composition needs the styles used during layout",
		"Composition source does not match the fragment tree",
		"The fragment tree has no handler named Missing",
		"Fragmentainer index 99 is out of range",
		"Fragmentainer record does not belong to this fragment tree",
	]);
});

test("same-named handlers keep distinct render data and connect once after transfer", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor, LayoutHandler } = await import("/src/index.js");
		const events = [];
		const make = (name) => class Example extends LayoutHandler {
			static transferId = name;
			afterLayout() {
				return { data: name, breakData: document.body };
			}
			afterRender({ data, placed }) {
				events.push([data, placed === undefined]);
			}
			fragmentConnected({ data }) {
				events.push(data);
			}
		};
		const source = document.createElement("p");
		source.textContent = "body";
		const A = make("first");
		const B = make("second");
		const flow = new Fragmenter(source, { width: 200, height: 120, handlers: [A, B] });
		document.body.append(...flow.flow());
		const live = events.splice(0);
		const tree = JSON.parse(JSON.stringify(flow.flow()));
		flow.destroy();
		const compositor = new Compositor(source, tree, {
			styles: [],
			handlers: { second: new B(), first: new A() },
		});
		const element = compositor.compose(0);
		document.body.append(element);
		document.body.append(element);
		compositor.destroy();
		return { live, events };
	});
	expect(result.live).toEqual([["first", true], ["second", true], "first", "second"]);
	expect(result.events).toEqual(result.live);
});

test("composition uses fresh registered handlers in tree order and accepts individual overrides", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor, LayoutHandler } = await import("/src/index.js");
		const events = [];
		class Header extends LayoutHandler {
			static transferId = "header";
			afterLayout() { return { data: "title" }; }
			afterRender({ data }) { events.push(data); }
			destroy() { events.push("destroy header"); }
		}
		class Footer extends LayoutHandler {
			static transferId = "footer";
			afterRender() { events.push("footer"); }
		}
		const source = document.createElement("p");
		source.textContent = "body";
		Fragmenter.handlers.register(Header).register(Footer);
		const fragmenter = new Fragmenter(source, { width: 200, height: 120 });
		const tree = JSON.parse(JSON.stringify(fragmenter.flow()));
		const original = fragmenter.handlers.get(Header);
		fragmenter.destroy();
		events.length = 0;

		Fragmenter.handlers = [Footer, Header];
		const compositor = new Compositor(source, tree, { styles: [] });
		const header = compositor.handlers.get(Header);
		compositor.compose(0);
		compositor.destroy();

		const preview = new Header();
		preview.afterRender = ({ data }) => events.push("preview " + data);
		const other = new Compositor(source, tree, { styles: [], handlers: { header: preview } });
		const overridden = other.handlers.get(Header) === preview;
		other.compose(0);
		other.destroy();
		return { fresh: header instanceof Header && header !== original, overridden, events };
	});
	expect(result).toEqual({
		fresh: true,
		overridden: true,
		events: ["title", "footer", "destroy header", "preview title", "footer"],
	});
});

test("a handler class can render a single unnamed slot without a global registration", async ({ page }) => {
	const text = await page.evaluate(async () => {
		const { Fragmenter, Compositor, LayoutHandler } = await import("/src/index.js");
		class Header extends LayoutHandler {
			renderFragment({ element }) { element.prepend("title "); }
		}
		const source = document.createElement("p");
		source.textContent = "body";
		const fragmenter = new Fragmenter(source, { width: 200, height: 120, handlers: [Header] });
		const tree = fragmenter.flow().toJSON();
		fragmenter.destroy();
		const compositor = new Compositor(source, tree, { styles: [], handlers: [Header] });
		const result = compositor.compose(0).textContent;
		compositor.destroy();
		return result;
	});
	expect(text).toBe("title body");
});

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

test("only JSON export requires JSON-compatible handler data", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, LayoutHandler } = await import("/src/index.js");
		const values = new Map([["title", "Chapter"]]);
		class Header extends LayoutHandler {
			resolveFragmentainerData() {
				return { data: { values } };
			}
			renderFragment({ element, data }) {
				element.prepend(data.values.get("title"));
			}
		}
		const source = document.createElement("section");
		source.innerHTML = '<div style="height: 100px">A</div><div style="height: 100px">B</div>';
		const fragmenter = new Fragmenter(source, { width: 200, height: 100, handlers: [Header] });
		const first = fragmenter.next().value.textContent;
		const count = fragmenter.fragments.length;
		const flow = fragmenter.flow();
		let error;
		try {
			flow.toJSON();
		} catch (e) {
			error = e.message;
		}
		const live = [...flow].map((el) => el.textContent);
		fragmenter.destroy();
		return { first, count, error, live };
	});
	expect(result).toEqual({
		first: "ChapterA", count: 1, error: "Handler data at slot 0 must be JSON-compatible", live: ["ChapterA", "ChapterB"],
	});
});

test("toJSON() resolves the full flow and iteration resumes with the range's running heading", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, LayoutHandler } = await import("/src/index.js");
		const resolved = [];
		class Heading extends LayoutHandler {
			resolveFragmentainerData({ fragmentainer: { index } }) {
				resolved.push(index);
				if (index === 0) this.title = "Introduction";
				if (index === 2) this.title = "Chapter 2";
				return { data: this.title };
			}
			renderFragment({ element, data }) {
				element.prepend(data);
			}
		}
		const source = document.createElement("section");
		source.innerHTML = '<div style="height: 100px"></div>'.repeat(3);
		const fragmenter = new Fragmenter(source, { width: 200, height: 100, handlers: [Heading] });
		const flow = fragmenter.flow({ start: 1, stop: 2 });
		const { fragmentainers } = flow.toJSON();
		const heading = flow.next().value.textContent;
		fragmenter.destroy();
		return { resolved, pages: fragmentainers.map(({ index }) => index), heading };
	});
	expect(result).toEqual({ resolved: [0, 1, 2, 0, 1], pages: [0, 1, 2], heading: "Introduction" });
});

test("reflow serializes retained pages and still iterates only the requested range", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor } = await import("/src/index.js");
		const source = document.createElement("section");
		source.innerHTML = ["A", "B", "C"].map((text) => `<div style="height: 100px">${text}</div>`).join("");
		const fragmenter = new Fragmenter(source, { width: 200, height: 100 });
		fragmenter.flow();
		const flow = fragmenter.reflow(1);
		const tree = JSON.parse(JSON.stringify(flow));
		const live = [...flow].map((element) => element.textContent);
		fragmenter.destroy();
		const compositor = new Compositor(source, tree, { styles: [] });
		const second = compositor.compose(1).textContent;
		const indices = compositor.fragmentainers.map(({ index }) => index);
		compositor.destroy();
		return { live, second, indices };
	});
	expect(result).toEqual({ live: ["B", "C"], second: "B", indices: [0, 1, 2] });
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

test("styles set during resolution apply to the first container and survive transfer", async ({ page }) => {
	const results = await page.evaluate(async () => {
		const { Fragmenter, Compositor, LayoutHandler } = await import("/src/index.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("section { color: rgb(23, 45, 67); }");
		class Theme extends LayoutHandler {
			resolveFragmentainerData() {
				this.context.addStyleSheet(sheet);
				this.context.setLiveProperty("--chapter", "3");
			}
		}
		const results = {};
		for (const method of ["next", "flow", "reflow", "toJSON"]) {
			const source = document.createElement("article");
			source.innerHTML = "<section>body</section>";
			const fragmenter = new Fragmenter(source, { width: 200, height: 120, handlers: [Theme] });
			let compositor;
			let iterator = fragmenter;
			if (method === "flow") iterator = fragmenter.flow();
			if (method === "reflow") {
				fragmenter.flow();
				iterator = fragmenter.reflow(0);
			}
			if (method === "toJSON") {
				const tree = JSON.parse(JSON.stringify(fragmenter.flow()));
				fragmenter.destroy();
				compositor = new Compositor(source, tree, { styles: [] });
				iterator = compositor[Symbol.iterator]();
			}
			const element = iterator.next().value;
			document.body.append(element);
			results[method] = [
				getComputedStyle(element.querySelector("section")).color,
				element.style.getPropertyValue("--chapter"),
			];
			element.remove();
			(compositor ?? fragmenter).destroy();
		}
		return results;
	});
	const expected = ["rgb(23, 45, 67)", "3"];
	expect(results).toEqual({ next: expected, flow: expected, reflow: expected, toJSON: expected });
});

test("compositors share selector rewrites on document stylesheets", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor } = await import("/src/index.js");
		const css = "p { margin: 0; height: 32px; } p + p { color: green; }";
		const layoutSheet = new CSSStyleSheet();
		layoutSheet.replaceSync(css);
		const source = document.createElement("section");
		source.innerHTML = "<p>A</p><p>B</p>";
		const flow = new Fragmenter(source, { width: 120, height: 32, styles: [layoutSheet] });
		const tree = JSON.parse(JSON.stringify(flow.flow()));
		flow.destroy();

		const style = document.createElement("style");
		style.textContent = css;
		document.head.append(style);
		const styles = [style.sheet];
		const first = new Compositor(source, tree, { styles });
		const second = new Compositor(source, tree, { styles });
		first.destroy();
		const pageTwo = second.compose(1);
		document.body.append(pageTwo);
		const secondColor = getComputedStyle(pageTwo.querySelector("p")).color;
		second.destroy();
		style.remove();
		return secondColor;
	});
	expect(result).toBe("rgb(0, 128, 0)");
});

test("a constructed sheet stays adopted until the last flow or compositor releases it", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor } = await import("/src/index.js");
		const source = document.createElement("p");
		source.textContent = "text";
		const styles = new CSSStyleSheet();
		styles.replaceSync("p { margin: 0; color: navy; }");
		const flow = new Fragmenter(source, { width: 120, height: 32, styles });
		const tree = flow.flow().toJSON();
		const first = new Compositor(source, tree, { styles });
		const second = new Compositor(source, tree, { styles });
		flow.destroy();
		first.destroy();
		const container = second.compose(0);
		document.body.append(container);
		const color = getComputedStyle(container.querySelector("p")).color;
		second.destroy();
		return { color, released: !document.adoptedStyleSheets.includes(styles) };
	});
	expect(result).toEqual({ color: "rgb(0, 0, 128)", released: true });
});

test("a cloned pre-destroy contentRoot preserves handler prepareContent mutations", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor, LayoutHandler } = await import("/src/index.js");
		class WrapHandler extends LayoutHandler {
			prepareContent({ content }) {
				const p = content.querySelector("p");
				const mark = document.createElement("strong");
				mark.textContent = "!";
				p.append(mark);
			}
			restoreContent({ content }) {
				content.querySelector("strong")?.remove();
			}
		}
		const template = document.createElement("template");
		template.innerHTML = "<p>hello</p><p>world</p>";
		const sheet = new CSSStyleSheet();
		sheet.replaceSync('p { margin: 0; height: 32px; } p::before { content: "> "; } p + p { color: green; }');
		const flow = new Fragmenter(template.content, { width: 120, height: 32, styles: [sheet], handlers: [WrapHandler] });
		const tree = JSON.parse(JSON.stringify(flow.flow()));
		const preparedCopy = flow.contentRoot.cloneNode(true);
		flow.destroy();

		const compositor = new Compositor(preparedCopy, tree, { styles: [sheet] });
		const pages = [...compositor];
		document.body.append(...pages);
		const out = {
			texts: pages.map((el) => el.textContent),
			secondColor: getComputedStyle(pages[1].querySelector("p")).color,
			restoredOriginal: flow.contentRoot.querySelector("strong") === null,
		};
		compositor.destroy();
		return out;
	});
	expect(result).toEqual({
		texts: ["> hello!", "> world"],
		secondColor: "rgb(0, 128, 0)",
		restoredOriginal: true,
	});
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

test("a measurer supplies the pseudos, sibling matches and generated boxes of a fragment tree", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor } = await import("/src/index.js");
		const { LayoutNode, Measurer } = await import("/src/layout.js");
		const { parseSiblingSelectors } = await import("/src/styles/sibling-selectors.js");
		class Box extends LayoutNode {
			#element;
			#children;
			constructor(element, children = []) {
				super();
				this.#element = element;
				this.#children = children;
			}
			get element() {
				return this.#element;
			}
			get children() {
				return this.#children;
			}
			get blockSize() {
				return 40;
			}
		}
		const pseudo = (name, text) => {
			const element = document.createElement("frag-pseudo");
			element.dataset.pseudo = name;
			element.textContent = text;
			return element;
		};
		class BoxMeasurer extends Measurer {
			#row = document.createElement("div");
			#icon = pseudo("icon", "");
			#outer = pseudo("before", "");
			#star = pseudo("before", "*");
			createRoot() {
				this.#row.className = "row";
				const [first, second] = this.content.children;
				const row = new Box(this.#row, [new Box(first), new Box(second, [new Box(this.#star)])]);
				const root = new Box(this.content, [row]);
				for (const node of [root, row, ...row.children, ...row.children[1].children]) node.context = this.context;
				return root;
			}
			getContentStyles() {
				return { sheets: this.styles };
			}
			getPreparedContent() {
				const [first, second] = this.content.children;
				return {
					pseudos: [
						{ element: this.#icon, host: this.#outer, resolved: null },
						{ element: this.#outer, host: first, resolved: "" },
						{ element: this.#star, host: second, resolved: "" },
					],
					refs: new Map([[second, parseSiblingSelectors("p + p")[0].token]]),
				};
			}
			isGenerated(node) {
				return node === this.#row;
			}
		}
		const source = document.createElement("section");
		source.innerHTML = "<p></p><p></p>";
		const styles = new CSSStyleSheet();
		styles.replaceSync('p + p::before { content: "*"; color: rgb(255, 0, 0); }');
		const flow = new Fragmenter(source, { width: 100, height: 40, styles: [styles], measurer: BoxMeasurer });
		const tree = JSON.parse(JSON.stringify(flow.flow()));
		flow.destroy();
		const compositor = new Compositor(source.cloneNode(true), tree, { styles });
		const containers = [...compositor];
		document.body.append(...containers);
		const paragraph = containers[1].querySelector("p");
		const result = {
			pages: containers.map((el) => el.innerHTML.replace(/data-ref="[^"]+"/, "data-ref")),
			native: getComputedStyle(paragraph, "::before").content,
			color: getComputedStyle(paragraph.firstChild).color,
		};
		compositor.destroy();
		return result;
	});
	expect(result.native).toBe("none");
	expect(result.color).toBe("rgb(255, 0, 0)");
	expect(result.pages).toEqual([
		'<div class="row" data-split-to=""><p data-frag-resolved-before="">' +
			'<frag-pseudo data-pseudo="before"><frag-pseudo data-pseudo="icon"></frag-pseudo></frag-pseudo></p></div>',
		'<div class="row" data-split-from=""><p data-ref data-frag-resolved-before="">' +
			'<frag-pseudo data-pseudo="before">*</frag-pseudo></p></div>',
	]);
});

test("a page-based body with columns transfers", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor, PageResolver } = await import("/src/index.js");
		const source = document.createElement("template");
		source.innerHTML = `<p id="intro">${"Some words. ".repeat(120)}</p>`;
		const styles = new CSSStyleSheet();
		styles.replaceSync("body { columns: 2; }");
		const flow = new Fragmenter(source.content, {
			resolver: new PageResolver([], { width: 300, height: 200 }),
			styles: [styles],
		});
		const direct = [...flow.flow()].map((el) => el.innerHTML);
		const tree = JSON.parse(JSON.stringify(flow.flow()));
		const content = flow.contentRoot;
		flow.destroy();
		const compositor = new Compositor(content, tree, { styles: [styles] });
		const composed = [...compositor].map((el) => el.innerHTML);
		compositor.destroy();
		return { direct, composed };
	});
	expect(result.composed.length).toBeGreaterThan(1);
	expect(result.composed).toEqual(result.direct);
});

test("a fragment tree reads the sheets of a measurer from another window", async ({ page }) => {
	const cssText = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const { LayoutNode, Measurer } = await import("/src/layout.js");
		const frame = document.createElement("iframe");
		document.body.append(frame);
		const style = frame.contentDocument.createElement("style");
		style.textContent = 'p { &::before { content: "*"; color: red; } } p::first-letter { color: blue; }';
		frame.contentDocument.head.append(style);
		class Box extends LayoutNode {
			get blockSize() {
				return 40;
			}
		}
		class BoxMeasurer extends Measurer {
			createRoot() {
				return Object.assign(new Box(), { context: this.context });
			}
			getContentStyles() {
				return { sheets: [style.sheet] };
			}
		}
		const flow = new Fragmenter(document.createElement("section"), { width: 100, height: 40, measurer: BoxMeasurer });
		const { cssText } = flow.flow().toJSON();
		flow.destroy();
		return cssText;
	});
	expect(cssText).toMatch(/frag-pseudo\[data-pseudo="before"\][^{]*\{ color: red/);
	expect(cssText).toContain("[data-split-from]::first-letter");
});

test("transfer guards lifecycle errors, empty pseudo children, regions and default Measurer", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, Compositor, LayoutHandler, RegionResolver } = await import("/src/index.js");
		const { Measurer } = await import("/src/layout.js");
		const catchName = (fn) => {
			try {
				fn();
				return null;
			} catch (error) {
				return error.name === "AbortError" ? "AbortError" : error.message;
			}
		};

		// Default Measurer.getPseudoSheet() returns null instead of throwing.
		const defaultPseudoSheet = new Measurer(null).getPseudoSheet();

		// layout() after flow() reattaches the measurer; toJSON() still indexes live contentRoot.
		const tpl = document.createElement("template");
		tpl.innerHTML = "<p>hello</p>";
		const reattached = new Fragmenter(tpl.content, { width: 200, height: 100 });
		const settledFlow = reattached.flow();
		reattached.layout();
		const reattachedTree = settledFlow.toJSON();
		const overlappingError = catchName(() => settledFlow.toJSON({ additionalSources: [reattached.contentRoot.firstChild] }));
		reattached.destroy();
		const abortedError = catchName(() => settledFlow.toJSON());

		// compose() after destroy() throws.
		const comp = new Compositor(reattached.contentRoot, reattachedTree, { styles: [] });
		comp.destroy();
		const composeAfterDestroy = catchName(() => comp.compose(0));

		// Duplicate transferId throws.
		class A extends LayoutHandler { static transferId = "dup"; }
		class B extends LayoutHandler { static transferId = "dup"; }
		const dupFlow = new Fragmenter(document.createElement("p"), { width: 200, height: 100, handlers: [A, B] });
		const dupError = catchName(() => dupFlow.flow().toJSON());
		dupFlow.destroy();

		// RegionResolver strips DOM element references in toJSON().
		const region = document.createElement("div");
		region.style.cssText = "width: 150px; height: 80px";
		document.body.append(region);
		const regionSource = document.createElement("p");
		regionSource.textContent = "in region";
		const regionFrag = new Fragmenter(regionSource, { resolver: new RegionResolver([region]) });
		const regionTree = JSON.parse(JSON.stringify(regionFrag.flow()));
		regionFrag.destroy();
		region.remove();
		const regionComp = new Compositor(regionSource, regionTree, { styles: [] });
		const regionText = regionComp.compose(0).textContent;
		regionComp.destroy();

		return {
			defaultPseudoSheet,
			overlappingError,
			abortedError,
			composeAfterDestroy,
			dupError,
			regionHasElement: "element" in regionTree.fragmentainers[0].constraints,
			regionText,
		};
	});
	expect(result).toEqual({
		defaultPseudoSheet: null,
		overlappingError: "Composition sources overlap",
		abortedError: "AbortError",
		composeAfterDestroy: "Cannot compose after destroy()",
		dupError: "Handler transfer IDs must be unique non-empty strings",
		regionHasElement: false,
		regionText: "in region",
	});
});
