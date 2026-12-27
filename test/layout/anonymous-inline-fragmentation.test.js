import { test, expect } from "../browser-fixture.js";

const WORDS = [
	"alpha",
	"bravo",
	"charlie",
	"delta",
	"echo",
	"foxtrot",
	"golf",
	"hotel",
	"india",
	"juliet",
	"kilo",
	"lima",
	"mike",
	"november",
	"oscar",
	"papa",
	"quebec",
	"romeo",
	"sierra",
	"tango",
	"uniform",
	"victor",
	"whiskey",
	"xray",
	"yankee",
	"zulu",
	"one",
	"two",
	"three",
	"four",
	"five",
	"six",
	"seven",
	"eight",
	"nine",
	"ten",
	"eleven",
	"twelve",
	"thirteen",
	"fourteen",
];

test.describe("Anonymous inline fragmentation", () => {
	test("keeps a leading inline image on the first fragment of a paragraph", async ({ page }) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const root = document.createElement("div");
			root.style.font = "16px/20px monospace";
			root.innerHTML = '<img width="20" height="16">' + "word ".repeat(40);
			const flow = new Fragmenter(root, { width: 160, height: 80, type: "page" });
			const counts = Array.from(flow, el => el.querySelectorAll("img").length);
			flow.destroy();
			return counts;
		});

		expect(pages.length).toBeGreaterThan(1);
		expect(pages[0]).toBe(1);
		expect(pages.slice(1).every(count => count === 0)).toBe(true);
	});

	test("reserves the inline image height before a block caption", async ({ page }) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const root = document.createElement("div");
			root.style.font = "16px/20px monospace";
			root.innerHTML = `<figure style="margin:0"><img width="80" height="80" style="vertical-align:top">
				<figcaption>Caption</figcaption></figure><div>After</div>`;
			const flow = new Fragmenter(root, { width: 160, height: 110, type: "page" });
			const text = Array.from(flow, el => el.textContent.trim());
			flow.destroy();
			return text;
		});

		expect(pages).toEqual(["Caption", "After"]);
	});

	for (const { name, markup } of [
		{ name: "alone in its block", markup: "<div><a>IMG</a></div><div>First</div>" },
		{ name: "before a block sibling", markup: "<div><a>\n<em>IMG</em>\n</a><div>First</div></div>" },
	]) {
		test(`reserves the height of an image nested in inline elements, ${name}`, async ({ page }) => {
			const pages = await page.evaluate(async (html) => {
				const { Fragmenter } = await import("/src/index.js");
				const root = document.createElement("div");
				root.style.font = "16px/20px monospace";
				root.innerHTML = `${html}<div>Second</div>`;
				const flow = new Fragmenter(root, { width: 160, height: 110, type: "page" });
				const text = Array.from(flow, el => el.textContent.trim());
				flow.destroy();
				return text;
			}, markup.replace("IMG", '<img width="80" height="80" style="vertical-align:top">'));

			expect(pages).toEqual(["First", "Second"]);
		});
	}

	test("breaks text around an absolutely positioned box as if it were not there", async ({ page }) => {
		const pages = await page.evaluate(async (words) => {
			const { Fragmenter } = await import("/src/index.js");
			const paginate = (marker, height, at) => {
				const root = document.createElement("div");
				root.style.cssText = "font:16px/20px monospace;orphans:3;widows:3";
				root.innerHTML = `<div>Before</div><div>${words.slice(0, at).join(" ")} ${marker}${words.slice(at).join(" ")}</div>`;
				const flow = new Fragmenter(root, { width: 160, height, type: "page" });
				const text = Array.from(flow, (el) => el.textContent.trim());
				flow.destroy();
				return text;
			};
			const marker = "<span style='position:absolute'></span>";
			return [[120, 20], [100, 19], [120, 38]].map(([height, at]) => [paginate(marker, height, at), paginate("", height, at)]);
		}, WORDS);

		for (const [marked, plain] of pages) expect(marked).toEqual(plain);
	});

	test("a line with large text beside an absolutely positioned box keeps its height", async ({ page }) => {
		const [divided, height] = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const root = document.createElement("div");
			root.style.font = "16px/20px monospace";
			root.innerHTML = "<div><span style='font-size:40px;line-height:60px'>Big</span> <span style='position:absolute'>1</span>small</div>";
			const { height } = document.body.appendChild(root).getBoundingClientRect();
			root.remove();
			const flow = new Fragmenter(root, { width: 300, height: 200, type: "page" });
			for (const _ of flow);
			const { blockSize } = flow.fragments[0];
			flow.destroy();
			return [blockSize, height];
		});

		expect(divided).toBeCloseTo(height, 1);
	});

	test("counts a link without a font size and the box in it as one line", async ({ page }) => {
		const sizes = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const root = document.createElement("div");
			root.style.font = "16px/20px monospace";
			root.innerHTML = "<div><a style='font-size:0'>1<span style='display:inline-block;font-size:16px'>2</span></a></div>";
			const { height } = document.body.appendChild(root).getBoundingClientRect();
			root.remove();
			const flow = new Fragmenter(root, { width: 160, height: 110, type: "page" });
			for (const _ of flow);
			const { blockSize } = flow.fragments[0];
			flow.destroy();
			return [blockSize, height];
		});

		expect(sizes[0]).toBeCloseTo(sizes[1], 1);
	});

	test("keeps white space between inline elements beside a block or float", async ({ page }) => {
		const results = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const block = "<div style='height:20px'></div>";
			const float = "<div style='float:left;width:20px;height:20px'></div>";
			return [
				`${block}<em>one two</em> <b>three</b> four`,
				`<em>one two</em>${float} <b>three</b> four`,
				`${block} <a></a> <a></a> ${block}`,
			].map((markup) => {
				const root = document.createElement("div");
				root.style.font = "16px/20px monospace";
				root.innerHTML = markup;
				const flow = new Fragmenter(root, { width: 200, height: 100 });
				const text = Array.from(flow, (el) => el.textContent.trim());
				const { blockSize } = flow.fragments[0];
				flow.destroy();
				return { text, blockSize };
			});
		});

		expect(results).toEqual([
			{ text: ["one two three four"], blockSize: 40 },
			{ text: ["one two three four"], blockSize: 20 },
			{ text: [""], blockSize: 40 },
		]);
	});

	test("splits a block inside nested inlines, with the text around it", async ({ page }) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const root = document.createElement("div");
			root.style.font = "16px/20px monospace";
			root.innerHTML = `<b><i>before<div><p>1</p><p>2</p><p>3</p><p>4</p>
				<p style="break-before:page">5</p></div>after</i></b>`;
			root.querySelectorAll("p").forEach((p) => (p.style.margin = 0));
			const flow = new Fragmenter(root, { width: 160, height: 60, type: "page" });
			const text = Array.from(flow, (el) => el.querySelector("b > i").textContent.replace(/\s+/g, ""));
			flow.destroy();
			return text;
		});

		expect(pages).toEqual(["before12", "34", "5after"]);
	});

	test("ignores vertical padding on a broken inline", async ({ page }) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const root = document.createElement("div");
			root.style.font = "16px/20px monospace";
			root.innerHTML =
				"<span style=\"padding-top:40px;padding-bottom:40px\"><div><p>1</p><p>2</p><p>3</p><p>4</p></div></span>";
			root.querySelectorAll("p").forEach((p) => (p.style.margin = 0));
			const flow = new Fragmenter(root, { width: 160, height: 60, type: "page" });
			const text = Array.from(flow, (el) => el.textContent.replace(/\s+/g, ""));
			flow.destroy();
			return text;
		});

		expect(pages).toEqual(["123", "4"]);
	});

	test("does not double-count lines when a broken inline shares a line with sibling text", async ({
		page,
	}) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const root = document.createElement("div");
			root.style.font = "16px/20px monospace";
			root.innerHTML =
				"<div>prefix <b>before<div><p>1</p><p>2</p></div>after</b> suffix</div><div>next</div>";
			root.querySelectorAll("p").forEach((p) => (p.style.margin = 0));
			const flow = new Fragmenter(root, { width: 240, height: 80, type: "page" });
			const text = Array.from(flow, (el) => el.textContent.trim().replace(/\s+/g, " "));
			flow.destroy();
			return text;
		});

		expect(pages).toEqual(["prefix before12after suffix", "next"]);
	});

	test("splits a broken inline with sibling text when it has no leading or trailing inline text", async ({
		page,
	}) => {
		const pages = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const root = document.createElement("div");
			root.style.font = "16px/20px monospace";
			root.innerHTML = "<div>prefix <b><div><p>1</p><p>2</p><p>3</p></div></b> suffix</div>";
			root.querySelectorAll("p").forEach((p) => (p.style.margin = 0));
			const flow = new Fragmenter(root, { width: 240, height: 60, type: "page" });
			const text = Array.from(flow, (el) => el.textContent.replace(/\s+/g, ""));
			flow.destroy();
			return text;
		});

		expect(pages).toEqual(["prefix12", "3suffix"]);
	});

	test("counts nested and mixed-metric inline runs as visual lines", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { measureLines } = await import("/src/measurement/line-box.js");
			const host = document.createElement("div");
			host.style.cssText =
				"position:absolute;left:-9999px;top:0;width:180px;font:16px/20px monospace";
			host.innerHTML = `
				<p data-case="nested"><em><strong><span>deeply nested inline text wraps across several visual lines without being counted once per ancestor</span></strong></em></p>
				<p data-case="metrics">water H<sub>2</sub>O and E=mc<sup>2</sup> plus <small>smaller inline text</small> followed by enough ordinary words to wrap repeatedly</p>
				<p data-case="mixed-font">small words <span style="font-size:32px">BIG</span> followed by ordinary text that wraps across several visual lines</p>
				<p data-case="image">text before <img alt="" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" style="width:40px;height:40px"> text after the image that wraps across several visual lines</p>
				<p data-case="inline-block">text before <span style="display:inline-block;width:30px;height:50px"></span> text after the inline block that wraps across several visual lines</p>
				<p data-case="fractional" style="line-height:17.3px">fractional line height text that wraps across several visual lines without accumulating an extra measured line</p>`;
			document.body.appendChild(host);

			const cases = {};
			for (const element of host.querySelectorAll("p")) {
				element.style.margin = "0";
				const measured = measureLines(element);
				// Text-node ranges are the reference here: unlike a range around the
				// whole paragraph, they do not also return rects for ancestor inline
				// elements. Prefer direct text children, which cover every line in the
				// mixed-metric cases; the fully nested case has one descendant text node.
				let textNodes = [...element.childNodes].filter(
					(node) => node.nodeType === Node.TEXT_NODE,
				);
				if (textNodes.length === 0) {
					const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
					textNodes = [];
					let node;
					while ((node = walker.nextNode())) textNodes.push(node);
				}
				const referenceTops = new Set();
				const range = document.createRange();
				for (const node of textNodes) {
					range.selectNodeContents(node);
					for (const rect of range.getClientRects()) {
						if (rect.width > 0 || rect.height > 0) {
							referenceTops.add(Math.round(rect.top * 4) / 4);
						}
					}
				}
				cases[element.dataset.case] = {
					count: measured.count,
					lineHeight: measured.lineHeight,
					referenceLineCount: referenceTops.size,
					tops: measured.blockStarts,
				};
			}
			host.remove();
			return cases;
		});

		for (const value of Object.values(result)) {
			expect(value.referenceLineCount).toBeGreaterThan(2);
			expect(value.count).toBe(value.referenceLineCount);
			expect(value.lineHeight).toBeGreaterThan(0);
			expect(value.tops).toEqual([...value.tops].sort((a, b) => a - b));
		}
		expect(result.nested.lineHeight).toBeCloseTo(20, 5);
		expect(result.fractional.lineHeight).toBeCloseTo(17.3, 1);
	});

	for (const { name, markup } of [
		{
			name: "fully nested runs",
			markup: `<p><em><strong><span>${WORDS.join(" ")}</span></strong></em></p>`,
		},
		{
			name: "partially nested runs",
			markup: `<p>${WORDS.slice(0, 10).join(" ")} <em>${WORDS.slice(10, 27).join(" ")}</em> ${WORDS.slice(27).join(" ")}</p>`,
		},
	]) {
		test(`preserves every text token while fragmenting ${name}`, async ({ page }) => {
			const result = await page.evaluate(
				async ({ markup }) => {
					const { Fragmenter, PageResolver } = await import("/src/index.js");
					const sheet = new CSSStyleSheet();
					sheet.replaceSync(`
						@page { size: 240px 100px; margin: 10px 20px; }
						p { margin: 0; font: 16px/20px monospace; }
					`);
					const template = document.createElement("template");
					template.innerHTML = markup;
					const flow = new Fragmenter(template.content, {
						resolver: PageResolver.fromStyleSheets([sheet]),
						styles: [sheet],
					});
					const context = flow.flow();
					const pageElements = [...context];
					const pageTokens = pageElements.map((element) =>
						element.textContent.trim().split(/\s+/).filter(Boolean),
					);
					const lineCounts = context.fragments.map((fragment) =>
						fragment.childFragments.reduce(
							(sum, child) =>
								sum + (child.childFragments[0]?.childFragments.length ?? 0),
							0,
						),
					);
					pageElements.forEach((element) => element.remove());
					flow.destroy();
					return { pageTokens, lineCounts };
				},
				{ markup },
			);

			expect(result.pageTokens.length).toBeGreaterThan(2);
			expect(result.pageTokens.every((tokens) => tokens.length > 0)).toBe(true);
			expect(result.pageTokens.flat()).toEqual(WORDS);
			expect(result.lineCounts).toHaveLength(result.pageTokens.length);
			// The 80px page content area holds at most four 20px line boxes. With
			// the default widows/orphans values, no text page should contain only one.
			for (const count of result.lineCounts) {
				expect(count).toBeGreaterThanOrEqual(2);
				expect(count).toBeLessThanOrEqual(4);
			}
		});
	}
});
