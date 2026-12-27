import { test, expect } from "../browser-fixture.js";

test.beforeEach(async ({ page }) => {
	await page.route("**/src/**/*.js", async route => {
		const response = await route.fetch();
		await route.fulfill({ response, headers: { ...response.headers(), "access-control-allow-origin": "*" } });
	});
});

test("a sandboxed frame supplies all line breaks before pagination", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("p { margin: 0; font: 16px/20px monospace; widows: 2; orphans: 2 }");
		const template = document.createElement("template");
		template.innerHTML = "<p>Beginning.</p><p>" + "one two <em>three four</em> five ".repeat(16) + "</p><p>End.</p>";
		const options = { width: 180, height: 100, styles: [sheet] };
		const baseline = new Fragmenter(template.content.cloneNode(true), options);
		const expected = Array.from(baseline, page => page.textContent);
		baseline.destroy();

		const flow = new Fragmenter(template.content, { ...options, measurer: FrameMeasurer });
		const measuring = flow.measure();
		const frame = document.querySelector("iframe");
		const sandbox = frame?.sandbox.value;
		await measuring;
		const { width, height } = frame.getBoundingClientRect();
		flow.releaseMeasurer();
		const detached = !frame.isConnected;
		const reads = [];
		for (const [target, name] of [
			[window, "getComputedStyle"],
			[Element.prototype, "computedStyleMap"],
			[Element.prototype, "getBoundingClientRect"],
			[window.Range.prototype, "getClientRects"],
			[window.Range.prototype, "getBoundingClientRect"],
		]) {
			const original = target[name];
			if (!original) continue;
			target[name] = function (...args) {
				reads.push(name);
				return original.apply(this, args);
			};
		}
		const actual = Array.from(flow, page => page.textContent);
		flow.destroy();
		return { expected, actual, sandbox, detached, reads, size: [width, height] };
	});
	expect(result.size).toEqual([0, 0]);
	expect(result.sandbox).toBe("allow-scripts");
	expect(result.detached).toBe(true);
	expect(result.expected.length).toBeGreaterThan(3);
	expect(result.actual).toEqual(result.expected);
	expect(result.reads).toEqual([]);
});

test("aborting measurement removes the frame", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
		const flow = new Fragmenter(document.createDocumentFragment(), {
			measurer: FrameMeasurer, width: 200, height: 100, styles: [],
		});
		const controller = new AbortController();
		try {
			const measuring = flow.measure({ signal: controller.signal });
			controller.abort();
			return await measuring.catch(error => [error.name, document.querySelectorAll("iframe").length]);
		} finally {
			flow.destroy();
		}
	});
	expect(result).toEqual(["AbortError", 0]);
});

for (const alternate of [false, true]) {
	test(`resume from the same text offsets at ${alternate ? "alternating widths" : "one width"}`, async ({ page }) => {
		const result = await page.evaluate(async alternate => {
			const { Fragmenter, PageResolver } = await import("/src/index.js");
			const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
			const sheet = new CSSStyleSheet();
			const widths = [200, alternate ? 150 : 200];
			sheet.replaceSync(`
				${alternate ? "" : "body { margin: 0 }"}
				@page { margin: 0; size: 200px 100px }
				@page :left { size: ${widths[1]}px 100px }
				p { margin: 0; font: 16px/20px monospace; widows: 1; orphans: 1; text-indent: 20px }
			`);
			const template = document.createElement("template");
			template.innerHTML = "<section><p>Start</p><p>" + "one <em>two three</em> four ".repeat(25) +
				"</p><p>" + "last words ".repeat(12) + "</p></section>";
			const options = () => ({ styles: [sheet], resolver: PageResolver.fromStyleSheets([sheet]) });
			const baseline = new Fragmenter(template.content.cloneNode(true), options());
			const expected = Array.from(baseline, page => page.textContent);
			baseline.destroy();
			const flow = new Fragmenter(template.content, { ...options(), measurer: FrameMeasurer });
			const actual = [];
			for await (const el of flow) actual.push(el.textContent);
			flow.destroy();
			return { expected, actual };
		}, alternate);
		expect(result.actual).toEqual(result.expected);
		expect(result.expected.length).toBeGreaterThan(3);
	});
}

test("frame selection finds soft wraps and falls back at preserved newlines", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { measureFrameOffsets, getSharedMeasurer, measureItemLines } = await import("/src/measurement/line-box.js");
		const { collectInlineItems } = await import("/src/measurement/collect-inlines.js");
		const { HORIZONTAL_AXES } = await import("/src/layout/flow-axes.js");
		const frame = document.createElement("iframe");
		frame.width = frame.height = "0";
		document.body.append(frame);
		const root = frame.contentDocument.body.attachShadow({ mode: "open" });
		const p = frame.contentDocument.createElement("p");
		p.style.cssText = "width: 6ch; font: 16px/20px monospace; white-space: pre-line";
		root.append(p);
		const measurer = getSharedMeasurer();
		function read(text) {
			p.textContent = text;
			const { items } = collectInlineItems(p.childNodes);
			const { boundaries } = measureItemLines(items, text, HORIZONTAL_AXES, "ltr");
			const expected = boundaries.map((_, i) => i ? measurer.offsetAtLine(items, boundaries, i) : 0);
			const searches = [];
			const actual = measureFrameOffsets({
				...measurer,
				offsetAtLine(items, boundaries, i) {
					searches.push(i);
					return measurer.offsetAtLine(items, boundaries, i);
				},
			}, items, boundaries);
			return { expected, actual, searches, ranges: root.getSelection().rangeCount };
		}
		const soft = read("alpha beta gamma delta");
		const hard = read("alpha\nbeta gamma delta");
		frame.remove();
		return { soft, hard };
	});
	expect(result.soft.expected.length).toBeGreaterThan(2);
	expect(result.soft.searches).toEqual([]);
	expect(result.hard.searches).toContain(1);
	for (const { expected, actual, ranges } of Object.values(result)) {
		expect(actual).toEqual(expected);
		expect(ranges).toBe(0);
	}
});

for (const alternating of [false, true]) {
	test(`measure ${alternating ? "left and right pages" : "named segments"} with one parent tree`, async ({ page }) => {
		const result = await page.evaluate(async alternating => {
			const { Fragmenter, PageResolver } = await import("/src/index.js");
			const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				@page { size: 220px 100px; margin: 0 }
				@page ${alternating ? ":left" : "narrow"} { size: 160px 100px }
				${alternating ? "" : "section:nth-child(2) { page: narrow }"}
				body, p { margin: 0 }
				section { break-after: page }
				p { font: 16px/20px monospace; orphans: 1; widows: 1; text-indent: 12px }
			`);
			const content = document.createDocumentFragment();
			for (let i = 0; i < 3; i++) {
				const section = document.createElement("section");
				for (let j = 0; j < 10; j++) {
					const p = document.createElement("p");
					p.textContent = `${i}.${j} ` + "one two three four five ".repeat(4);
					section.append(p);
				}
				content.append(section);
			}
			const options = () => ({ styles: [sheet], resolver: PageResolver.fromStyleSheets([sheet]) });
			const baseline = new Fragmenter(content.cloneNode(true), options());
			const describe = el => [el.constraints.contentArea.inlineSize, el.textContent];
			const expected = Array.from(baseline, describe);
			baseline.destroy();

			const flow = new Fragmenter(content, { ...options(), measurer: FrameMeasurer });
			const frames = new Set();
			const segments = new Set();
			const actual = [];
			let root;
			function record(el) {
				const tree = flow.measurer.createRoot();
				root ??= tree;
				if (root !== tree) throw new Error("Replaced the root");
				for (const frame of document.querySelectorAll("iframe")) {
					if (frame.offsetWidth || frame.offsetHeight) throw new Error("Nonzero frame");
					frames.add(frame);
				}
				segments.add(flow.segment);
				actual.push(describe(el));
				if (actual.length > expected.length) throw new Error("Unexpected page");
			}
			await flow.measure();
			const initial = document.querySelectorAll("iframe").length;
			if (alternating) {
				for await (const el of flow) record(el);
			} else {
				while (true) {
					await flow.measure();
					const { value, done } = flow.next();
					if (done) break;
					record(value);
				}
			}
			const remaining = document.querySelectorAll("iframe").length;
			flow.destroy();
			return { expected, actual, frames: frames.size, initial, segments: segments.size, remaining };
		}, alternating);
		expect(result.actual).toEqual(result.expected);
		expect(new Set(result.actual.map(([width]) => width)).size).toBe(2);
		expect(result.segments).toBe(3);
		expect(result.initial).toBe(1);
		expect(result.frames).toBe(1);
		expect(result.remaining).toBe(0);
	});
}

test("each segment is requested ahead at the width of its own pages", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			@page { size: 180px 100px; margin: 0 }
			@page narrow { size: 140px 100px }
			section { break-after: page }
			section:nth-child(3) { page: narrow }
			p { margin: 0; font: 16px/20px monospace }
		`);
		const template = document.createElement("template");
		template.innerHTML = [1, 2, 3, 4].map(i => `<section><p>${i} ${"one two three ".repeat(30)}</p></section>`).join("");
		const options = { styles: [sheet] };
		const baseline = new Fragmenter(template.content.cloneNode(true), options);
		const expected = Array.from(baseline, el => el.textContent);
		baseline.destroy();

		const requests = [];
		const post = window.MessagePort.prototype.postMessage;
		window.MessagePort.prototype.postMessage = function (...args) {
			requests.push(args[0].width);
			return post.apply(this, args);
		};
		const flow = new Fragmenter(template.content, { ...options, measurer: FrameMeasurer });
		const actual = [];
		for await (const el of flow) actual.push(el.textContent);
		flow.destroy();
		return { expected, actual, requests };
	});
	expect(result.actual).toEqual(result.expected);
	expect(result.requests).toEqual([180, 180, 140, 180]);
});

test("an error in a segment measured ahead is thrown when layout reaches it", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("section { break-after: page }");
		const template = document.createElement("template");
		template.innerHTML = "<section>One</section><section>Two</section>" +
			"<section style='display: flex'><div style='columns: 2'>Three</div></section>";
		const flow = new Fragmenter(template.content, { width: 200, height: 100, styles: [sheet], measurer: FrameMeasurer });
		const pages = [];
		try {
			for await (const el of flow) pages.push(el.textContent);
		} catch (error) {
			return { pages, message: error.message, frames: document.querySelectorAll("iframe").length };
		} finally {
			flow.destroy();
		}
	});
	expect(result.pages).toEqual(["One", "Two"]);
	expect(result.message).toContain("does not support columns inside flex boxes");
	expect(result.frames).toBe(0);
});

test("a break on an unexpected line gets the offsets of its whole segment", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			section { break-after: page }
			p { margin: 0; font: 16px/20px monospace }
			.whole { break-inside: avoid }
		`);
		const template = document.createElement("template");
		const text = `<p>${"one two three four ".repeat(80)}</p>`;
		// Each box leaves most of a page empty, so the text breaks far from
		// where the page ends would be if the content were continuous.
		template.innerHTML = `<section>${`<p class="whole">${"Line<br>".repeat(31)}</p>`.repeat(3)}${text}</section><section>${text}</section>`;
		const options = { width: 200, height: 800, styles: [sheet] };
		const baseline = new Fragmenter(template.content.cloneNode(true), options);
		const expected = Array.from(baseline, el => el.textContent);
		baseline.destroy();

		const requests = [];
		const post = window.MessagePort.prototype.postMessage;
		window.MessagePort.prototype.postMessage = function (...args) {
			requests.push(Boolean(args[0].allOffsets));
			return post.apply(this, args);
		};
		const flow = new Fragmenter(template.content, { ...options, measurer: FrameMeasurer });
		const actual = [];
		for await (const el of flow) actual.push(el.textContent);
		flow.destroy();
		return { expected, actual, requests };
	});
	expect(result.actual).toEqual(result.expected);
	expect(result.requests.filter(Boolean)).toHaveLength(1);
});

test("boxes keep their specified heights and lists their items", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			p { margin: 0; font: 16px/20px monospace }
			.fixed { height: 130px }
			.minimum { min-height: 90px }
			.clipped { height: 60px; overflow: hidden }
		`);
		const template = document.createElement("template");
		template.innerHTML = ["fixed", "minimum", "clipped", "fixed"].map(name =>
			`<div class="${name}"><p>${name}</p></div><p>After ${name}</p>`).join("") +
			`<ol>${"<li>one two three four five six seven</li>".repeat(5)}</ol>`;
		const options = { width: 200, height: 100, styles: [sheet] };
		const describe = flow => flow.fragments.map(({ blockSize, childFragments }) =>
			[blockSize, ...childFragments.map(child => child.blockSize)]);
		const baseline = new Fragmenter(template.content.cloneNode(true), options);
		Array.from(baseline);
		const expected = describe(baseline);
		baseline.destroy();
		const flow = new Fragmenter(template.content, { ...options, measurer: FrameMeasurer });
		for await (const el of flow) void el;
		const actual = describe(flow);
		flow.destroy();
		return { expected, actual };
	});
	expect(result.expected.length).toBeGreaterThan(3);
	expect(result.actual).toEqual(result.expected);
});

test("break and page values apply before a box and its first children", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			@page { size: 200px 100px; margin: 0; }
			@page wide { size: 300px 100px; }
			.wide { page: wide; }
			.recto { break-before: right; }
		`);
		const paginate = async (options) => {
			const content = document.createRange().createContextualFragment(
				"<section><p>One</p><div><p class=recto>Two</p></div><div><p class=wide>Three</p></div></section><p class=recto>Four</p>");
			const flow = new Fragmenter(content, { styles: [sheet], ...options });
			const pages = [];
			for await (const el of flow) pages.push([el.style.width, el.textContent.trim()]);
			flow.destroy();
			return pages;
		};
		return { expected: await paginate({}), actual: await paginate({ measurer: FrameMeasurer }) };
	});
	expect(result.expected.map(([, text]) => text)).toEqual(["One", "", "Two", "Three", "Four"]);
	expect(result.actual).toEqual(result.expected);
});

test("the frame gets all elements, with scripts emptied", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync("p:first-child { height: 300px; }");
		const paginate = async (options) => {
			const content = document.createRange().createContextualFragment(`<main>
				<script>if (window !== parent) document.body.remove()</script><p>One</p>
				<svg viewBox="0 0 10 10" width="50"><use xlink:href="#a"/></svg>
				<ul><li>Two</li></ul><math><mfrac><mi>a</mi><mi>b</mi></mfrac></math><pre>Three\n\nFour</pre>
			</main>`);
			const flow = new Fragmenter(content, { styles: [sheet], width: 200, height: 60, ...options });
			const pages = [];
			for await (const el of flow) pages.push(el.innerHTML);
			flow.destroy();
			return pages;
		};
		return { expected: await paginate({}), actual: await paginate({ measurer: FrameMeasurer }) };
	});
	expect(result.expected.length).toBeGreaterThan(2);
	expect(result.actual).toEqual(result.expected);
});

for (const alternate of [false, true]) {
	test(`split tables like the normal measurer at ${alternate ? "alternating widths" : "one width"}`, async ({ page }) => {
		const result = await page.evaluate(async alternate => {
			const { Fragmenter, PageResolver } = await import("/src/index.js");
			const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				@page { size: 400px 400px; margin: 0 }
				${alternate ? "@page :left { size: 240px 400px }" : ""}
				table { border-collapse: collapse; font: 16px/20px monospace }
				td, th { border: 1px solid; padding: 2px }
			`);
			const paginate = async (options) => {
				const content = document.createRange().createContextualFragment(`<table>
					<tfoot><tr><td colspan="3">Footer</td></tr></tfoot>
					<thead><tr><th>A</th><th>B</th><th>C</th></tr></thead>
					<tr><td rowspan="3">${"spans rows ".repeat(12)}</td><td>one</td><td>two</td></tr>
					<tr><td>${"tall cell ".repeat(100)}</td><td>${"beside it ".repeat(10)}</td></tr>
					<tr><td>three</td><td>four</td></tr>
					${"<tr><td>five</td><td>six</td><td>seven</td></tr>".repeat(8)}
				</table>`);
				const flow = new Fragmenter(content, {
					styles: [sheet], resolver: PageResolver.fromStyleSheets([sheet]), ...options,
				});
				const pages = [];
				// Each flow numbers its ids differently.
				for await (const el of flow) pages.push(el.innerHTML.replace(/frag\d+-/g, "frag-"));
				const sizes = flow.fragments.map(({ blockSize }) => blockSize);
				flow.destroy();
				return { pages, sizes };
			};
			return { expected: await paginate({}), actual: await paginate({ measurer: FrameMeasurer }) };
		}, alternate);
		expect(result.expected.pages.length).toBeGreaterThan(2);
		expect(result.actual).toEqual(result.expected);
	});
}

for (const alternate of [false, true]) {
	test(`pseudo-elements are measured at ${alternate ? "alternating widths" : "one width"}`, async ({ page }) => {
		const result = await page.evaluate(async (alternate) => {
			const { Fragmenter } = await import("/src/index.js");
			const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				@page { size: 200px 160px; margin: 10px; }
				${alternate ? "@page :left { margin: 10px 30px; }" : ""}
				section::after { content: "End"; display: block; height: 50px; }
				p::before { content: "Label "; display: inline-block; width: 60px; }
				p { counter-increment: p; }
				p::after { content: " [" counter(p) "]"; }
			`);
			const paginate = async (options) => {
				const content = document.createRange().createContextualFragment(
					`<section>${"<p>Some <q>quoted</q> text that takes several lines</p>".repeat(5)}</section><p>Last</p>`);
				const flow = new Fragmenter(content, { styles: [sheet], ...options });
				const pages = [];
				for await (const el of flow) pages.push(el.innerHTML.replace(/"frag\d+-/g, "\"frag-"));
				flow.destroy();
				return { pages, left: content.querySelectorAll("frag-pseudo").length };
			};
			return { expected: await paginate({}), actual: await paginate({ measurer: FrameMeasurer }) };
		}, alternate);
		expect(result.expected.pages.length).toBeGreaterThan(3);
		expect(result.actual).toEqual(result.expected);
	});
}

test("fixed boxes of any segment are on the same pages, at the same place", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			@page { size: 200px 100px; margin: 0 }
			body { margin: 0 }
			p { margin: 0; font: 16px/20px monospace }
			h2 { break-before: page }
			i { position: fixed; display: block; width: 20px; height: 20px; margin-top: 5px }
			section { padding: 10px 25px 0; direction: rtl }
		`);
		const text = `<p>${"one two three four ".repeat(10)}</p>`;
		const paginate = async (options) => {
			const content = document.createRange().createContextualFragment(
				`<p>A</p><i>1</i>${text}<h2>B</h2><p>C</p><i>2</i>${text}<h2>D</h2><section><p>E</p><i>3</i>${text}</section>`);
			const flow = new Fragmenter(content, { styles: [sheet], ...options });
			const pages = [];
			for await (const el of flow) {
				const copies = Array.from(el.querySelectorAll("[data-fixed-frame]"), frame => frame.outerHTML);
				pages.push([el.style.position, el.textContent, ...copies]);
			}
			flow.destroy();
			return pages;
		};
		return { expected: await paginate({}), actual: await paginate({ measurer: FrameMeasurer }) };
	});
	expect(result.expected.length).toBeGreaterThan(5);
	expect(result.expected.every(([, , ...copies]) => copies.length === 3)).toBe(true);
	expect(result.actual).toEqual(result.expected);
});

for (const [name, css, html] of [
	["elements without a box of their own", `
		body { counter-reset: c }
		b { counter-increment: c }
		b::after, h2::before { content: "[" counter(c) "]" }
		s { display: none; counter-increment: c 10 }
		div { display: contents; counter-reset: d }
		h2 { counter-increment: d }
		h2::after { content: counters(d, ".") }
	`, "<p>x <b>a</b> <s><b>n</b></s> TEXT <span><b>b</b></span> TEXT</p><section><div><h2>H</h2><p>TEXT</p></div><h2>I</h2></section>"],
	["pseudo-elements", `
		body { counter-reset: c }
		p::before { counter-increment: c; content: "<" counter(c) ">" }
		p::after, b::after { counter-increment: c 10; content: "<" counter(c) ">" }
	`, "<p>TEXT</p><section><p>TEXT <b>b TEXT</b></p></section><p>TEXT</p>"],
	["counters made inside a box that continues", `
		b { counter-increment: c }
		b::after { content: "[" counter(c) "]" }
	`, "<p><b>a</b> TEXT TEXT <b>b</b></p><p><b>c</b></p>"],
	["text resumed at another width", `
		@page :left { size: 160px 100px }
		b { counter-increment: c 9999 }
		b::after { content: "[" counter(c) "]" }
	`, `<p>${"one <b>x</b> two ".repeat(40)}</p>`],
	["lists and page numbers", `
		@page { size: 200px 120px; margin-bottom: 20px; @bottom-center { content: counter(page) } }
		ol ol { counter-reset: c; list-style: none }
		ol ol li { counter-increment: c }
		ol ol li::before { content: counters(c, ".") " " counter(page) " " }
	`, "<ol start=3><li>TEXT</li><li>a<ol><li>TEXT</li><li>b</li></ol></li><li value=9>TEXT</li><li>c</li></ol>"],
]) {
	test(`counters are shown as with the normal measurer: ${name}`, async ({ page }) => {
		const render = async isFramed => {
			const count = await page.evaluate(async ([css, html, isFramed]) => {
				const { Fragmenter } = await import("/src/index.js");
				const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(`
					@page { size: 200px 100px; margin: 0 }
					body { margin: 0 }
					p, h2, li { margin: 0; font: 16px/20px monospace }
					${css}
				`);
				const content = document.createRange().createContextualFragment(html.replaceAll("TEXT", "one two three four ".repeat(8)));
				const flow = new Fragmenter(content, { styles: [sheet], ...(isFramed && { measurer: FrameMeasurer }) });
				document.body.replaceChildren();
				for await (const el of flow) {
					const { inlineSize, blockSize } = el.constraints.contentArea;
					const box = document.createElement("page-box");
					box.style.cssText = `float: left; outline: 1px solid; width: ${inlineSize}px; height: ${blockSize}px`;
					box.append(el);
					document.body.append(box);
				}
				return document.body.children.length;
			}, [css, html, isFramed]);
			const image = await page.screenshot();
			await page.reload();
			return { count, image };
		};
		const expected = await render(false);
		const actual = await render(true);
		expect(expected.count).toBeGreaterThan(2);
		expect(actual.count).toBe(expected.count);
		expect(actual.image.equals(expected.image)).toBe(true);
	});
}

const LAYOUTS = {
	"vertical-rl text": [
		":root { writing-mode: vertical-rl } @page :left { margin-top: 40px }",
		"<p>one two three four</p>".repeat(9) + `<p>${"five six seven ".repeat(30)}</p>`,
	],
	"right-to-left text on left and right pages": [
		"body { direction: rtl } @page :left { margin-left: 60px }",
		`<p>${"one two three ".repeat(40)}</p>`,
	],
	"boxes across the flow": [
		".across { writing-mode: vertical-rl; width: 70px; height: 50px; margin: 15px 0 5px }",
		"<p>one two three</p><div class=across><p>four</p></div>".repeat(4),
	],
	"columns with a spanner and text after them": [
		".columns { columns: 2; column-gap: 10% } h2 { column-span: all; margin: 0; font: 16px/20px monospace }",
		`<div class=columns><p>${"one two ".repeat(20)}</p><h2>three four</h2><p>${"five six ".repeat(20)}</p></div><p>${"seven ".repeat(40)}</p>`,
	],
	"columns that end a box with padding": [
		".columns { columns: 2; column-gap: 0 } section { padding-bottom: 20px }",
		`<section><p>one</p><div class=columns><p>${"two ".repeat(16)}</p></div></section>`,
	],
	"a forced break in the columns of body": [
		"body { columns: 2 } section { break-after: page }",
		"<section>one</section><section>two</section><section>three</section>",
	],
	"styles that depend on the class of body": [
		".dark p { font-size: 26px }",
		`<p>${"one two three ".repeat(20)}</p>`,
	],
	"lines without text": [
		"b { display: inline-block; width: 80px; height: 30px }",
		`<p>${"<b></b>".repeat(12)}</p><p>${"one two ".repeat(40)}</p>`,
	],
	"an empty box before a named page": [
		"h1 { page: wide; margin: 0 } @page wide { size: 260px 120px }",
		"<span></span><h1>one</h1><p>two</p>",
	],
};
for (const [name, [css, html]] of Object.entries(LAYOUTS)) {
	test(`places ${name} as in the document`, async ({ page }) => {
		const result = await page.evaluate(async ({ css, html }) => {
			const { Fragmenter } = await import("/src/index.js");
			const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
			document.body.className = "dark";
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`@page { size: 200px 120px; margin: 10px } body { margin: 0 } p { margin: 0; font: 16px/20px monospace } ${css}`);
			const describe = ({ node, blockOffset, blockSize, inlineSize, childFragments }) =>
				[node?.element?.localName, blockOffset, blockSize, inlineSize, childFragments.map(describe)];
			const paginate = async (options) => {
				const flow = new Fragmenter(document.createRange().createContextualFragment(html), { styles: [sheet], ...options });
				const pages = [];
				for await (const el of flow) {
					const { inlineSize, blockSize } = el.constraints.contentArea;
					pages.push([el.dataset.blockFlow, inlineSize, blockSize, el.textContent]);
				}
				const boxes = flow.fragments.map(describe);
				flow.destroy();
				return { pages, boxes };
			};
			return { expected: await paginate({}), actual: await paginate({ measurer: FrameMeasurer }) };
		}, { css, html });
		expect(result.expected.pages.length).toBeGreaterThan(1);
		expect(result.actual).toEqual(result.expected);
	});
}

/** Pages of 200px by 100px from both measurers, with what the frame was asked for. */
function paginateFloats(page, html) {
	return page.evaluate(async html => {
		const { Fragmenter } = await import("/src/index.js");
		const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			p, div { margin: 0; font: 16px/20px monospace; orphans: 1; widows: 1 }
			.float { float: left; width: 80px }
			.whole { break-inside: avoid }
			.next { break-before: page }
		`);
		const requests = [];
		const post = window.MessagePort.prototype.postMessage;
		window.MessagePort.prototype.postMessage = function (...args) {
			requests.push(args[0].overrides.some(([, name]) => name === "data-measure-hidden"));
			return post.apply(this, args);
		};
		const boxes = ({ blockOffset, blockSize, childFragments }) => [blockOffset, blockSize, childFragments.map(boxes)];
		const paginate = async (options) => {
			const content = document.createRange().createContextualFragment(html);
			const flow = new Fragmenter(content, { styles: [sheet], width: 200, height: 100, ...options });
			const pages = [];
			let message = null;
			try {
				for await (const el of flow) pages.push(el.textContent);
			} catch (error) {
				message = error.message;
			}
			const result = { pages, boxes: flow.fragments.map(boxes), message };
			flow.destroy();
			return result;
		};
		return { expected: await paginate({}), actual: await paginate({ measurer: FrameMeasurer }), requests };
	}, html);
}

const TEXT = "one two three four ".repeat(12);

for (const [name, html] of [
	["a split float beside text", `<div class="float" style="height: 150px"></div><p>${TEXT}</p>`],
	["text that clears a split float", `<div class="float" style="height: 150px"></div><p>one</p><p style="clear: left">${TEXT}</p>`],
	["a float that overflows its box past a forced break", `<div style="height: 40px"><div class="float" style="height: 150px"></div></div><p class="next">${TEXT}</p>`],
	["a float inside a pushed float", `<p>one</p><div class="float whole next"><div class="float" style="width: 30px; height: 30px"></div>${TEXT}</div>`],
	["a grid item that finished beside a float", `<div style="display: grid; grid-template-columns: 1fr 1fr"><p>${TEXT.slice(0, 80)}</p><div><div class="float" style="width: 30px; height: 220px"></div><p>${TEXT}</p></div></div>`],
	["a float that goes on past the end of its box", `<div style="height: 20px"><div class="float" style="width: 40px; height: 60px">${"one ".repeat(6)}</div><p>${"two ".repeat(8)}</p></div>`],
	["white space between inline boxes beside a float", `<div><div class="float" style="height: 150px"></div>${"<em>one two</em> <b>three</b> ".repeat(12)}</div>`],
]) {
	test(`paginate ${name}`, async ({ page }) => {
		const { expected, actual } = await paginateFloats(page, html);
		expect(expected.pages.length).toBeGreaterThan(1);
		expect(actual).toEqual(expected);
	});
}

test("a pushed float is measured once without it and once after the break", async ({ page }) => {
	const { expected, actual, requests } = await paginateFloats(page,
		`<p>one</p><p>two</p><div class="float whole" style="height: 90px"></div><p>${TEXT.slice(0, 100)}</p>`);
	expect(expected.pages.length).toBeGreaterThan(1);
	expect(actual).toEqual(expected);
	expect(requests).toEqual([false, true, false]);
});

test("shadow trees are measured with their own styles", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const { FrameMeasurer } = await import("/src/measurement/frame-measurer.js");
		customElements.define("x-connected", class extends HTMLElement {
			connectedCallback() {
				if (this.shadowRoot) return;
				const styles = "<style>:host { display: block; padding: 9px } ::slotted(p) { margin: 7px 0 !important }</style>";
				this.attachShadow({ mode: "open" }).innerHTML = `${styles}<slot></slot>`;
			}
		});
		customElements.define("x-label", class extends HTMLElement {
			constructor() {
				super();
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(":host { display: inline-block } b { display: block; width: 70px; height: 30px }");
				this.attachShadow({ mode: "open" }).innerHTML = "<b></b>";
				this.shadowRoot.adoptedStyleSheets = [sheet];
			}
		});
		customElements.define("x-plain", class extends HTMLElement {});
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			@page { size: 200px 160px; margin: 10px }
			@page :left { margin: 10px 25px }
			body { margin: 0 }
			p { margin: 0; font: 16px/20px monospace }
			x-plain:defined { display: block; height: 50px }
		`);
		const text = "one two three four ".repeat(8);
		const paginate = async (options) => {
			const template = document.createElement("template");
			template.innerHTML = `<p>${"<x-label></x-label> ".repeat(8)}</p><x-plain></x-plain>` +
				`<x-connected><p>${text}</p><p>${text}</p></x-connected><p>${text}</p>`;
			const flow = new Fragmenter(template.content, { styles: [sheet], ...options });
			const pages = [];
			for await (const el of flow) pages.push(el.textContent);
			const sizes = flow.fragments.map(({ childFragments }) => childFragments.map(({ blockSize }) => blockSize));
			flow.destroy();
			return { pages, sizes };
		};
		return { expected: await paginate({}), actual: await paginate({ measurer: FrameMeasurer }) };
	});
	expect(result.expected.pages.length).toBeGreaterThan(3);
	expect(result.actual).toEqual(result.expected);
});
