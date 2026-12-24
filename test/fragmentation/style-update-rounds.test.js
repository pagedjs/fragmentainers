import { test, expect } from "../browser-fixture.js";

// Chromium styles the whole document again on the first read after content
// with counters is attached or restyled, so a segment's measurement path is
// held to a bounded number of write-then-read rounds. Chromium's
// RecalcStyleCount counts the style updates the path forces.
async function recalcsDuring(page, fn, args) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Performance.enable");
	const count = async () => {
		const { metrics } = await cdp.send("Performance.getMetrics");
		return metrics.find((m) => m.name === "RecalcStyleCount").value;
	};
	await page.evaluate(() => void document.body.offsetHeight);
	const before = await count();
	const result = await page.evaluate(fn, args);
	const after = await count();
	await cdp.detach();
	await page.evaluate(() => window.flow?.destroy());
	return { result, recalcs: after - before };
}

// One `h2` starting each segment, followed by `blocks` paragraphs.
async function flowSections({ css, segments, blocks }) {
	const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
	const sheet = new CSSStyleSheet();
	sheet.replaceSync(css);
	const frag = document.createDocumentFragment();
	for (let s = 0; s < segments; s++) {
		const h = document.createElement("h2");
		h.textContent = `Section ${s}`;
		frag.appendChild(h);
		for (let i = 0; i < blocks; i++) {
			const p = document.createElement("p");
			p.textContent = "block";
			if (i === 0) p.className = "first";
			frag.appendChild(p);
		}
	}
	window.flow = new Fragmenter(frag, { width: 300, height: 400, styles: [sheet] });
	const fragments = [...window.flow.flow()];
	for (const f of fragments) document.body.appendChild(f);
	void document.body.offsetHeight;
	const texts = fragments.map((f) => f.textContent);
	for (const f of fragments) f.remove();
	return { pages: fragments.length, texts };
}

test.describe("pseudo materialization style updates", () => {
	const segments = 6;

	test("counter() in ::before on every paragraph costs two style updates per segment", async ({
		page,
	}) => {
		const { result, recalcs } = await recalcsDuring(page, flowSections, {
			segments,
			blocks: 4,
			css: `
				body { counter-reset: para; }
				h2 { height: 40px; margin: 0; break-before: page; }
				p { height: 30px; margin: 0; counter-increment: para; }
				p::before { content: counter(para) " "; }
			`,
		});
		expect(result.pages).toBe(segments);
		// One serves both the host and the relocation reads, one the reflow;
		// setup, composition and the read-back add a fixed few.
		expect(recalcs).toBeLessThanOrEqual(2 * segments + 4);
	});

	test("an author counter on one heading per segment costs two style updates per segment", async ({
		page,
	}) => {
		const { result, recalcs } = await recalcsDuring(page, flowSections, {
			segments,
			blocks: 4,
			css: `
				body { counter-reset: chap; }
				h2 { height: 40px; margin: 0; break-before: page; counter-increment: chap; }
				h2::before { content: "Chapter " counter(chap) ". "; }
				p { height: 30px; margin: 0; }
			`,
		});
		expect(result.pages).toBe(segments);
		expect(recalcs).toBeLessThanOrEqual(2 * segments + 4);
	});

	test("a pseudo that resolves to none leaves no synthetic behind", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				h2 { margin: 0; break-before: page; }
				p { margin: 0; counter-increment: n; }
				p::before { content: counter(n) ". "; }
				p.plain::before { content: none; }
			`);
			const template = document.createElement("template");
			template.innerHTML = `<h2>A</h2><p>one</p><p class="plain">two</p>
				<h2>B</h2><p class="plain">three</p><p>four</p>`;
			const flow = new Fragmenter(template.content, { width: 300, height: 400, styles: [sheet] });
			const fragments = [...flow.flow()];
			const counts = [];
			for (const f of fragments) document.body.appendChild(f);
			for (const f of fragments) {
				counts.push({
					plain: f.querySelectorAll("p.plain > frag-pseudo").length,
					counted: f.querySelectorAll("p:not(.plain) > frag-pseudo").length,
				});
			}
			for (const f of fragments) f.remove();
			flow.destroy();
			return counts;
		});
		expect(result).toEqual([
			{ plain: 0, counted: 1 },
			{ plain: 0, counted: 1 },
		]);
	});

	test("an :empty host keeps the ::before it had before its synthetics were inserted", async ({
		page,
	}) => {
		const texts = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				h2 { margin: 0; break-before: page; }
				div { counter-increment: n; }
				div::after { content: counter(n); }
				div:empty::before { content: "EMPTY"; }
			`);
			const template = document.createElement("template");
			template.innerHTML = "<h2>A</h2><div></div><h2>B</h2><div></div>";
			const flow = new Fragmenter(template.content, { width: 300, height: 400, styles: [sheet] });
			const fragments = [...flow.flow()];
			const texts = fragments.map((f) => f.textContent);
			flow.destroy();
			return texts;
		});
		expect(texts).toEqual(["AEMPTY1", "BEMPTY2"]);
	});
});

// Arranges the second segment of a measured flow whose extra handler hides
// every `.hide` top-level element inline in beforeMeasure, and reports
// the segment's children and which of them computed style was read for.
async function arrangeSecondSegment(page, css) {
	return page.evaluate(async (css) => {
		const { DOMMeasurer } = await import("/src/measurement/measure.js");
		const { FlowContext } = await import("/src/fragmentation/flow-context.js");
		const { LayoutHandler } = await import("/src/handlers/handler.js");
		const { defaultHandlers } = await import("/src/handlers/catalog.js");

		class Hider extends LayoutHandler {
			beforeMeasure({ root }) {
				for (const el of root.querySelectorAll(":scope > .hide")) el.style.display = "none";
			}
		}
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`h2 { break-before: page; } ${css}`);
		const template = document.createElement("template");
		template.innerHTML = `<h2>A</h2><p>a</p>
			<h2 id="second">B</h2><p id="hidden" class="hide">x</p><p id="kept" class="hide keep">y</p><p id="custom">z</p>`;
		const context = new FlowContext({ handlerClasses: [...defaultHandlers, Hider] });
		const measurer = new DOMMeasurer(template.content, [sheet], context);
		measurer.prepare();
		measurer.setup();

		const read = new Set();
		const gcs = window.getComputedStyle;
		window.getComputedStyle = function (el, ...rest) {
			if (el?.id) read.add(el.id);
			return gcs.call(this, el, ...rest);
		};
		const tree = {
			setChildren(children) {
				this.children = children;
			},
		};
		try {
			const second = measurer.sourceNodes.find((n) => n.id === "second");
			measurer.arrange({ childBreakTokens: [{ node: { element: second }, isBreakBefore: true }] }, tree);
		} finally {
			window.getComputedStyle = gcs;
			measurer.release();
		}
		return { children: tree.children.map((n) => n.element.id), read: [...read].sort() };
	}, css);
}

test.describe("segment children display", () => {
	test("an element a handler hides inline is left out without a computed-style read", async ({
		page,
	}) => {
		const { children, read } = await arrangeSecondSegment(page, "");
		expect(children).toEqual(["second", "custom"]);
		expect(read).toEqual([]);
	});

	test("a sheet's !important display outranks a handler's inline display: none", async ({ page }) => {
		const { children } = await arrangeSecondSegment(page, ".keep { display: block !important; }");
		expect(children).toEqual(["second", "kept", "custom"]);
	});

	test("a display set through var() is read from computed style", async ({ page }) => {
		const { children, read } = await arrangeSecondSegment(
			page,
			"#custom { --shown: none; display: var(--shown); }",
		);
		expect(children).toEqual(["second"]);
		expect(read).toContain("custom");
	});
});

test.describe("segment arrangement", () => {
	test("a persistent element stays connected while segments are arranged", async ({ page }) => {
		const segments = 4;
		const result = await page.evaluate(async (segments) => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			let disconnects = 0;
			customElements.define(
				"persistent-probe",
				class extends HTMLElement {
					disconnectedCallback() {
						disconnects++;
					}
				},
			);
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("h2 { break-before: page; margin: 0; } p { margin: 0; }");
			const template = document.createElement("template");
			template.innerHTML =
				"<persistent-probe data-frag-persistent=\"\">P</persistent-probe>" +
				Array.from({ length: segments }, (_, i) => `<h2>S${i}</h2><p>x</p>`).join("");
			const flow = new Fragmenter(document.importNode(template.content, true), {
				width: 300,
				height: 400,
				styles: [sheet],
			});
			const pages = [...flow.flow()].length;
			const during = disconnects;
			flow.destroy();
			return { pages, disconnects: during };
		}, segments);
		expect(result.pages).toBeGreaterThanOrEqual(segments);
		// Re-inserting it on each arrangement would disconnect it once per
		// segment crossing.
		expect(result.disconnects).toBeLessThanOrEqual(1);
	});
});
