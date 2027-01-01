import { test, expect } from "../browser-fixture.js";

test.describe("PageResolver", () => {
	test("returns default size when no rules", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const DEFAULT_SIZE = { width: 816, height: 1056 };
			const resolver = new PageResolver([], DEFAULT_SIZE);
			const c = resolver.resolve(0, null, null);
			return {
				contentArea: c.contentArea,
				margins: c.margins,
			};
		});
		expect(result.margins).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
		expect(result.contentArea).toEqual({ inlineSize: 816, blockSize: 1056 });
	});

	test("defaults to US Letter when no size given", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([]);
			const c = resolver.resolve(0, null, null);
			return c.contentArea;
		});
		expect(result).toEqual({ inlineSize: 816, blockSize: 1056 });
	});

	test("universal @page with explicit size", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const M0 = { top: "0px", right: "0px", bottom: "0px", left: "0px" };
			const resolver = new PageResolver([new PageRule({ size: "600px 800px", margin: M0 })], {
				width: 816,
				height: 1056,
			});
			const c = resolver.resolve(0, null, null);
			return { inlineSize: c.contentArea.inlineSize, blockSize: c.contentArea.blockSize };
		});
		expect(result.inlineSize).toBe(600);
		expect(result.blockSize).toBe(800);
	});

	test("universal @page with named size (a4)", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([new PageRule({ size: "a4" })], {
				width: 816,
				height: 1056,
			});
			const c = resolver.resolve(0, null, null);
			return { inlineSize: c.pageBoxSize.inlineSize, blockSize: c.pageBoxSize.blockSize };
		});
		expect(result.inlineSize).toBeCloseTo(210 * 96 / 25.4);
		expect(result.blockSize).toBeCloseTo(297 * 96 / 25.4);
	});

	test("named size with landscape orientation", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([new PageRule({ size: "letter landscape" })], {
				width: 816,
				height: 1056,
			});
			const c = resolver.resolve(0, null, null);
			return { inlineSize: c.pageBoxSize.inlineSize, blockSize: c.pageBoxSize.blockSize };
		});
		expect(result.inlineSize).toBe(1056);
		expect(result.blockSize).toBe(816);
	});

	test("bare landscape rotates default", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const DEFAULT_SIZE = { width: 816, height: 1056 };
			const resolver = new PageResolver([new PageRule({ size: "landscape" })], DEFAULT_SIZE);
			const c = resolver.resolve(0, null, null);
			return { inlineSize: c.pageBoxSize.inlineSize, blockSize: c.pageBoxSize.blockSize };
		});
		expect(result.inlineSize).toBe(1056);
		expect(result.blockSize).toBe(816);
	});

	test("applies margins and computes content area", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver(
				[new PageRule({ size: "800px 1000px", margin: { top: "50px", right: "40px", bottom: "50px", left: "40px" } })],
				{ width: 816, height: 1056 },
			);
			const c = resolver.resolve(0, null, null);
			return { inlineSize: c.contentArea.inlineSize, blockSize: c.contentArea.blockSize };
		});
		expect(result.inlineSize).toBe(720);
		expect(result.blockSize).toBe(900);
	});

	test("left and right pages with mirrored margins are equally wide", async ({ page }) => {
		const [right, left] = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				@page { size: 148mm 210mm }
				@page :right { margin: 0 10mm 0 13mm }
				@page :left { margin: 0 13mm 0 10mm }
			`);
			const resolver = PageResolver.fromStyleSheets([sheet]);
			return [0, 1].map((index) => resolver.resolve(index, null, null).contentArea.inlineSize);
		});
		expect(left).toBe(right);
	});

	test("subtracts page padding and used border widths from the page area", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const edges = { top: "20px", right: "20px", bottom: "20px", left: "20px" };
			const border = Object.fromEntries(
				["top", "right", "bottom", "left"].map((side) => [
					side,
					{ width: "5px", style: "solid", color: "red" },
				]),
			);
			const resolver = new PageResolver([
				new PageRule({
					size: "600px 800px",
					margin: { top: "50px", right: "50px", bottom: "50px", left: "50px" },
					padding: edges,
					border,
				}),
			]);
			const c = resolver.resolve(0, null, null);
			return {
				contentArea: c.contentArea,
				padding: c.padding,
				borderWidths: c.borderWidths,
			};
		});

		expect(result).toEqual({
			contentArea: { inlineSize: 450, blockSize: 650 },
			padding: { top: 20, right: 20, bottom: 20, left: 20 },
			borderWidths: { top: 5, right: 5, bottom: 5, left: 5 },
		});
	});

	test("resolves padding percentages against the corresponding page axis", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([
				{
					size: "600px 800px",
					padding: { top: "10%", right: "10%", bottom: "10%", left: "10%" },
				},
			]);
			return resolver.resolve(0, null, null);
		});

		expect(result.padding).toEqual({ top: 80, right: 60, bottom: 80, left: 60 });
		expect(result.contentArea).toEqual({ inlineSize: 480, blockSize: 640 });
	});

	test("logical margins, padding and borders follow the root element's writing mode", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const { flowAxes } = await import("/src/layout/flow-axes.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`@page {
				margin-block: 10px 20px;
				margin-inline-start: 30px;
				padding-block-start: 4px;
				border-inline-end: 5px solid;
			}`);
			const resolver = PageResolver.fromStyleSheets([sheet]);
			return [flowAxes(), flowAxes("vertical-rl", "rtl")].map((axes) => {
				resolver.rootAxes = axes;
				const { margins, padding, borderWidths } = resolver.resolve(0, null, null);
				return { margins, padding, borderWidths };
			});
		});
		expect(result).toEqual([
			{
				margins: { top: 10, right: 0, bottom: 20, left: 30 },
				padding: { top: 4, right: 0, bottom: 0, left: 0 },
				borderWidths: { top: 0, right: 5, bottom: 0, left: 0 },
			},
			{
				margins: { top: 0, right: 10, bottom: 30, left: 20 },
				padding: { top: 0, right: 4, bottom: 0, left: 0 },
				borderWidths: { top: 5, right: 0, bottom: 0, left: 0 },
			},
		]);
	});

	test("a direction on body does not turn the logical margins", async ({ page }) => {
		const lefts = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			return ["body", "html"].map((selector) => {
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(`@page { margin: 0; margin-inline-start: 40px; } ${selector} { direction: rtl; }`);
				const template = document.createElement("template");
				template.innerHTML = "<p>A</p>";
				const [el] = new Fragmenter(template.content, { styles: [sheet] });
				return el.constraints.margins.left;
			});
		});
		expect(lefts).toEqual([40, 0]);
	});

	test("the later or important one of a physical and a logical name sets the edge", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`@page {
				margin-block-start: 30px;
				margin-top: 10px;
				margin-left: 10px;
				margin-inline-start: 40px;
				border: 5px solid;
				border-block-start-style: none;
				margin-block-end: 30px !important;
				margin-bottom: 10px;
			}
			@page :first { margin-bottom: 20px; }`);
			const { margins, borderWidths } = PageResolver.fromStyleSheets([sheet]).resolve(0, null, null);
			return { top: margins.top, bottom: margins.bottom, left: margins.left, borderTop: borderWidths.top };
		});
		expect(result).toEqual({ top: 10, bottom: 30, left: 40, borderTop: 0 });
	});

	test("suppresses border width for none and hidden styles", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([
				{
					border: {
						top: { width: "20px", style: "none" },
						right: { width: "20px", style: "hidden" },
						bottom: { width: "thin", style: "solid" },
						left: { width: "thick", style: "double" },
					},
				},
			]);
			return resolver.resolve(0, null, null).borderWidths;
		});

		expect(result).toEqual({ top: 0, right: 0, bottom: 1, left: 5 });
	});

	test("cascades padding edges and border subproperties independently", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([
				{
					size: "600px 800px",
					padding: { top: "10px", right: "10px", bottom: "10px", left: "10px" },
					border: {
						top: { width: "2px", style: "solid", color: "red" },
						left: { width: "2px", style: "solid", color: "red" },
					},
				},
				{
					pseudo: ["first"],
					padding: { left: "30px" },
					border: { top: { width: "7px", color: "blue" } },
				},
			]);
			const c = resolver.resolve(0, null, null);
			return {
				padding: c.padding,
				borderWidths: c.borderWidths,
				border: resolver.cascadeRules(c.matchedRules).border,
			};
		});

		expect(result.padding).toEqual({ top: 10, right: 10, bottom: 10, left: 30 });
		expect(result.borderWidths).toEqual({ top: 7, right: 0, bottom: 0, left: 2 });
		expect(result.border.top).toEqual({ width: "7px", style: "solid", color: "blue" });
	});

	test("clamps a page area consumed by padding and borders to zero", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([
				{
					size: "100px 100px",
					padding: { top: "80px", right: "80px", bottom: "80px", left: "80px" },
				},
			]);
			return resolver.resolve(0, null, null).contentArea;
		});
		expect(result).toEqual({ inlineSize: 0, blockSize: 0 });
	});

	test("resolves em margins against the root font size", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const em = { top: "2em", right: "2em", bottom: "2em", left: "2em" };
			const resolver = new PageResolver([new PageRule({ size: "600px 800px", margin: em })], {
				width: 816,
				height: 1056,
			});
			return resolver.resolve(0, null, null).margins;
		});
		expect(result).toEqual({ top: 32, right: 32, bottom: 32, left: 32 });
	});

	test("resolves em and rem against the font size of the page, which inherits the root's", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			document.documentElement.style.fontSize = "20px";
			return ["", "font-size: 10px", "font-size: 75%", "font-size: xxx-large"].map((fontSize) => {
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(`@page { size: 40em; margin: 4em 4rem; padding: 1em; border: 0.5em solid; ${fontSize} }`);
				const template = document.createElement("template");
				template.innerHTML = "<p>A</p>";
				const [el] = new Fragmenter(template.content, { styles: [sheet] });
				const { pageBoxSize, margins, padding, borderWidths } = el.constraints;
				return [pageBoxSize.width, margins.top, margins.left, padding.top, borderWidths.top];
			});
		});
		expect(result).toEqual([
			[800, 80, 80, 20, 10],
			[400, 40, 40, 10, 5],
			[600, 60, 60, 15, 8],
			[1920, 192, 192, 48, 24],
		]);
	});

	test("resolves percentage margins against the corresponding page axis", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const pct = { top: "10%", right: "10%", bottom: "10%", left: "10%" };
			const resolver = new PageResolver([new PageRule({ size: "600px 800px", margin: pct })], {
				width: 816,
				height: 1056,
			});
			return resolver.resolve(0, null, null).margins;
		});
		expect(result).toEqual({ top: 80, right: 60, bottom: 80, left: 60 });
	});

	test("resolves an em page size without throwing", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([new PageRule({ size: "20em" })], {
				width: 816,
				height: 1056,
			});
			const c = resolver.resolve(0, null, null);
			return { inlineSize: c.pageBoxSize.inlineSize, blockSize: c.pageBoxSize.blockSize };
		});
		expect(result).toEqual({ inlineSize: 320, blockSize: 320 });
	});

	test(":first pseudo-class matches only page 0", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const M0 = { top: "0px", right: "0px", bottom: "0px", left: "0px" };
			const resolver = new PageResolver(
				[
					new PageRule({ size: "600px 800px", margin: M0 }),
					new PageRule({ pseudo: ["first"], size: "400px 500px" }),
				],
				{ width: 816, height: 1056 },
			);

			const c0 = resolver.resolve(0, null, null);
			const c1 = resolver.resolve(1, null, null);
			return { c0Inline: c0.contentArea.inlineSize, c1Inline: c1.contentArea.inlineSize };
		});
		expect(result.c0Inline).toBe(400);
		expect(result.c1Inline).toBe(600);
	});

	test(":left/:right alternate by page index", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver(
				[
					new PageRule({ size: "600px 800px" }),
					new PageRule({
						pseudo: ["right"],
						margin: { top: "0px", right: "100px", bottom: "0px", left: "0px" },
					}),
					new PageRule({ pseudo: ["left"], margin: { top: "0px", right: "0px", bottom: "0px", left: "100px" } }),
				],
				{ width: 816, height: 1056 },
			);

			const c0 = resolver.resolve(0, null, null);
			const c1 = resolver.resolve(1, null, null);
			return {
				c0Right: c0.margins.right,
				c0Left: c0.margins.left,
				c1Left: c1.margins.left,
				c1Right: c1.margins.right,
			};
		});
		expect(result.c0Right).toBe(100);
		expect(result.c0Left).toBe(0);
		expect(result.c1Left).toBe(100);
		expect(result.c1Right).toBe(0);
	});

	test("named page rule matches only its named page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const M0 = { top: "0px", right: "0px", bottom: "0px", left: "0px" };
			const resolver = new PageResolver(
				[new PageRule({ size: "600px 800px", margin: M0 }), new PageRule({ name: "chapter", size: "500px 700px", margin: M0 })],
				{ width: 816, height: 1056 },
			);

			const cNone = resolver.resolve(0, null, null);
			const chapterRoot = blockNode({ children: [blockNode({ page: "chapter" })] });
			const cChapter = resolver.resolve(1, chapterRoot, null);
			return {
				noneInline: cNone.contentArea.inlineSize,
				chapterInline: cChapter.contentArea.inlineSize,
			};
		});
		expect(result.noneInline).toBe(600);
		expect(result.chapterInline).toBe(500);
	});

	test("cascade: named+pseudo overrides named overrides pseudo overrides universal", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const M0 = { top: "0px", right: "0px", bottom: "0px", left: "0px" };
				const resolver = new PageResolver(
				[
					new PageRule({ size: "100px 100px", margin: M0 }),
					new PageRule({ pseudo: ["first"], size: "200px 200px", margin: M0 }),
					new PageRule({ name: "cover", size: "300px 300px", margin: M0 }),
					new PageRule({ name: "cover", pseudo: ["first"], size: "400px 400px", margin: M0 }),
				],
				{ width: 816, height: 1056 },
			);

			const coverRoot = blockNode({ children: [blockNode({ page: "cover" })] });
			const c = resolver.resolve(0, coverRoot, null);
			return c.contentArea.inlineSize;
		});
		expect(result).toBe(400);
	});

	test("cascade: margins merge from multiple rules", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const resolver = new PageResolver(
				[
					new PageRule({ size: "600px 800px", margin: { top: "10px", right: "10px", bottom: "10px", left: "10px" } }),
					new PageRule({ name: "wide", margin: { left: "50px", right: "50px" } }),
				],
				{ width: 816, height: 1056 },
			);

			const wideRoot = blockNode({ children: [blockNode({ page: "wide" })] });
			const c = resolver.resolve(0, wideRoot, null);
			return c.margins;
		});
		expect(result.top).toBe(10);
		expect(result.left).toBe(50);
		expect(result.right).toBe(50);
	});

	test("specificity: :first (0,1,0) beats :right (0,0,1) on first-right page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const M0 = { top: "0px", right: "0px", bottom: "0px", left: "0px" };
			const resolver = new PageResolver(
				[
					new PageRule({ pseudo: ["right"], size: "200px 200px", margin: M0 }),
					new PageRule({ pseudo: ["first"], size: "400px 400px", margin: M0 }),
				],
				{ width: 816, height: 1056 },
			);
			return resolver.resolve(0, null, null).contentArea.inlineSize;
		});
		expect(result).toBe(400);
	});

	test("specificity: named (1,0,0) beats :blank:right (0,1,1)", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");
			const M0 = { top: "0px", right: "0px", bottom: "0px", left: "0px" };
			const resolver = new PageResolver(
				[
					new PageRule({ pseudo: ["blank", "right"], size: "200px 200px", margin: M0 }),
					new PageRule({ name: "cover", size: "400px 400px", margin: M0 }),
				],
				{ width: 816, height: 1056 },
			);
			const coverRoot = blockNode({ children: [blockNode({ page: "cover" })] });
			return resolver.resolve(0, coverRoot, null, true).contentArea.inlineSize;
		});
		expect(result).toBe(400);
	});

	test("specificity helpers produce [f,g,h] tuples and compare lexicographically", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { PageRule } = await import("/src/resolvers/page-resolver.js");
			const rA = new PageRule({ name: "artsy", pseudo: ["left"] });
			const rB = new PageRule({ name: "artsy", pseudo: ["first"] });
			const rC = new PageRule({ name: "artsy", pseudo: ["first", "left"] });
			const rD = new PageRule({ name: "artsy" });
			const rE = new PageRule({ pseudo: ["blank", "left"] });
			return {
				specA: rA.specificity,
				specB: rB.specificity,
				specC: rC.specificity,
				specD: rD.specificity,
				specE: rE.specificity,
				cBeatsA: rC.compareSpecificity(rA) > 0,
				cBeatsB: rC.compareSpecificity(rB) > 0,
				bBeatsA: rB.compareSpecificity(rA) > 0,
				aBeatsD: rA.compareSpecificity(rD) > 0,
				dBeatsE: rD.compareSpecificity(rE) > 0,
			};
		});
		expect(result.specA).toEqual([1, 0, 1]);
		expect(result.specB).toEqual([1, 1, 0]);
		expect(result.specC).toEqual([1, 1, 1]);
		expect(result.specD).toEqual([1, 0, 0]);
		expect(result.specE).toEqual([0, 1, 1]);
		expect(result.cBeatsA).toBe(true);
		expect(result.cBeatsB).toBe(true);
		expect(result.bBeatsA).toBe(true);
		expect(result.aBeatsD).toBe(true);
		expect(result.dBeatsE).toBe(true);
	});

	test("multi-pseudo: :blank:left only matches blank left pages", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver(
				[new PageRule({ pseudo: ["blank", "left"], size: "400px 400px" })],
				{ width: 816, height: 1056 },
			);
			const blankLeft = resolver.resolve(1, null, null, true).contentArea.inlineSize;
			const blankRight = resolver.resolve(0, null, null, true).contentArea.inlineSize;
			const nonBlankLeft = resolver.resolve(1, null, null, false).contentArea.inlineSize;
			return { blankLeft, blankRight, nonBlankLeft };
		});
		expect(result.blankLeft).toBe(400);
		expect(result.blankRight).toBe(816);
		expect(result.nonBlankLeft).toBe(816);
	});

	test("document-order tiebreak: later rule wins at equal specificity", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const M0 = { top: "0px", right: "0px", bottom: "0px", left: "0px" };
			const resolver = new PageResolver(
				[
					new PageRule({ size: "300px 300px", margin: M0 }),
					new PageRule({ size: "500px 500px", margin: M0 }),
				],
				{ width: 816, height: 1056 },
			);
			return resolver.resolve(0, null, null).contentArea.inlineSize;
		});
		expect(result).toBe(500);
	});

	test("cascades page counter directives independently", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([
				{ counterReset: "chapter 1", counterIncrement: "page 1" },
				{ counterReset: "none" },
				{
					pseudo: ["right"],
					counterReset: "chapter 3",
					counterIncrement: "page 2",
				},
				{ pseudo: ["first"], counterIncrement: "page 0" },
			]);
			const firstRight = resolver.resolve(0, null, null);
			const left = resolver.resolve(1, null, null);
			return {
				firstRight: {
					counterReset: firstRight.counterReset,
					counterIncrement: firstRight.counterIncrement,
				},
				left: {
					counterReset: left.counterReset,
					counterIncrement: left.counterIncrement,
				},
			};
		});

		expect(result.firstRight).toEqual({
			counterReset: "chapter 3",
			counterIncrement: "page 0",
		});
		expect(result.left).toEqual({
			counterReset: "none",
			counterIncrement: "page 1",
		});
	});

	test("invalid pseudo-class causes rule to be dropped", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parsePageRulesFromCSS } = await import("/src/resolvers/page-resolver.js");
			const rules = parsePageRulesFromCSS([
				"@page :unknown { size: 300px 300px; }",
				"@page { size: 500px 500px; }",
			]);
			return rules.map((r) => ({ name: r.name, pseudo: r.pseudo }));
		});
		expect(result).toHaveLength(1);
		expect(result[0]).toEqual({ name: null, pseudo: [] });
	});

	test("a selector list makes a rule for each of its selectors", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver, collectPageRules } = await import("/src/resolvers/page-resolver.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("@page { margin: 10px; }");
			// Chromium drops a rule with a selector list; Firefox keeps it.
			Object.defineProperty(sheet.cssRules[0], "selectorText", { value: "a, b:first" });
			const resolver = new PageResolver(collectPageRules(sheet.cssRules));
			const marginTop = (pageIndex, name) =>
				resolver.cascadeRules(resolver.matchRules(pageIndex, name)).margin?.top ?? null;
			return [marginTop(1, "a"), marginTop(0, "b"), marginTop(1, "b"), marginTop(0, null)];
		});
		expect(result).toEqual(["10px", "10px", null, null]);
	});

	test("selector parser: multi-pseudo tokenizer", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parsePageSelector } = await import("/src/resolvers/page-resolver.js");
			return {
				empty: parsePageSelector(""),
				namedOnly: parsePageSelector("artsy"),
				pseudoOnly: parsePageSelector(":first"),
				namedPseudo: parsePageSelector("artsy:first"),
				multiPseudo: parsePageSelector(":blank:left"),
				namedMulti: parsePageSelector("artsy:first:left"),
				dedup: parsePageSelector(":first:first:left"),
				caseInsensitive: parsePageSelector(":FIRST:Left"),
				invalid: parsePageSelector(":unknown"),
				mixedInvalid: parsePageSelector("artsy:first:bogus"),
			};
		});
		expect(result.empty).toEqual({ name: null, pseudo: [], nth: null });
		expect(result.namedOnly).toEqual({ name: "artsy", pseudo: [], nth: null });
		expect(result.pseudoOnly).toEqual({ name: null, pseudo: ["first"], nth: null });
		expect(result.namedPseudo).toEqual({ name: "artsy", pseudo: ["first"], nth: null });
		expect(result.multiPseudo).toEqual({ name: null, pseudo: ["blank", "left"], nth: null });
		expect(result.namedMulti).toEqual({ name: "artsy", pseudo: ["first", "left"], nth: null });
		expect(result.dedup).toEqual({ name: null, pseudo: ["first", "left"], nth: null });
		expect(result.caseInsensitive).toEqual({ name: null, pseudo: ["first", "left"], nth: null });
		expect(result.invalid).toBeNull();
		expect(result.mixedInvalid).toBeNull();
	});

	test("selector parser: :nth() argument forms", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parsePageSelector } = await import("/src/resolvers/page-resolver.js");
			return {
				integer: parsePageSelector(":nth(2)"),
				everyTwo: parsePageSelector(":nth(2n)"),
				odd: parsePageSelector(":nth(2n+1)"),
				oddKeyword: parsePageSelector(":nth(odd)"),
				evenKeyword: parsePageSelector(":nth(even)"),
				negative: parsePageSelector(":nth(-n+3)"),
				named: parsePageSelector("chapter:nth(2)"),
				combined: parsePageSelector(":nth(2):first"),
				whitespace: parsePageSelector(":nth( 2n + 1 )"),
				caseInsensitive: parsePageSelector(":NTH(2)"),
				missingArg: parsePageSelector(":nth"),
				emptyArg: parsePageSelector(":nth()"),
				bareWithArg: parsePageSelector(":first(2)"),
				bogusArg: parsePageSelector(":nth(abc)"),
				duplicateNth: parsePageSelector(":nth(2):nth(3)"),
				spacedName: parsePageSelector("chapter :first"),
			};
		});
		expect(result.integer).toEqual({ name: null, pseudo: [], nth: { a: 0, b: 2 } });
		expect(result.everyTwo).toEqual({ name: null, pseudo: [], nth: { a: 2, b: 0 } });
		expect(result.odd).toEqual({ name: null, pseudo: [], nth: { a: 2, b: 1 } });
		expect(result.oddKeyword).toEqual({ name: null, pseudo: [], nth: { a: 2, b: 1 } });
		expect(result.evenKeyword).toEqual({ name: null, pseudo: [], nth: { a: 2, b: 0 } });
		expect(result.negative).toEqual({ name: null, pseudo: [], nth: { a: -1, b: 3 } });
		expect(result.named).toEqual({ name: "chapter", pseudo: [], nth: { a: 0, b: 2 } });
		expect(result.combined).toEqual({ name: null, pseudo: ["first"], nth: { a: 0, b: 2 } });
		expect(result.whitespace).toEqual({ name: null, pseudo: [], nth: { a: 2, b: 1 } });
		expect(result.caseInsensitive).toEqual({ name: null, pseudo: [], nth: { a: 0, b: 2 } });
		expect(result.missingArg).toBeNull();
		expect(result.emptyArg).toBeNull();
		expect(result.bareWithArg).toBeNull();
		expect(result.bogusArg).toBeNull();
		expect(result.duplicateNth).toBeNull();
		expect(result.spacedName).toEqual({ name: "chapter", pseudo: ["first"], nth: null });
	});

	test("matchRules: :nth(2n) fires on every even page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const rule = new PageRule({ nth: { a: 2, b: 0 }, margin: { top: "50px", right: "0px", bottom: "0px", left: "0px" } });
			const resolver = new PageResolver([new PageRule({ size: "600px 800px" }), rule]);
			return [0, 1, 2, 3, 4].map(
				(i) => resolver.matchRules(i, null, false).includes(rule),
			);
		});
		expect(result).toEqual([false, true, false, true, false]);
	});

	test("matchRules: :nth(-n+3) matches only the first three pages", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const rule = new PageRule({ nth: { a: -1, b: 3 } });
			const resolver = new PageResolver([new PageRule({ size: "600px 800px" }), rule]);
			return [0, 1, 2, 3, 4].map(
				(i) => resolver.matchRules(i, null, false).includes(rule),
			);
		});
		expect(result).toEqual([true, true, true, false, false]);
	});

	test("specificity: :nth() bumps the g component like :first", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule } = await import("/src/resolvers/page-resolver.js");
			return {
				bare: new PageRule().specificity,
				nth: new PageRule({ nth: { a: 0, b: 2 } }).specificity,
				first: new PageRule({ pseudo: ["first"] }).specificity,
			};
		});
		expect(result.bare).toEqual([0, 0, 0]);
		expect(result.nth).toEqual([0, 1, 0]);
		expect(result.first).toEqual([0, 1, 0]);
	});

	test("pageOrientation: rotate-left swaps dimensions", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver(
				[new PageRule({ size: "600px 800px", pageOrientation: "rotate-left" })],
				{ width: 816, height: 1056 },
			);
			const c = resolver.resolve(0, null, null);
			return { inlineSize: c.pageBoxSize.inlineSize, blockSize: c.pageBoxSize.blockSize };
		});
		expect(result.inlineSize).toBe(800);
		expect(result.blockSize).toBe(600);
	});

	test("toConstraintSpace() produces correct values", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver(
				[new PageRule({ size: "600px 800px", margin: { top: "20px", right: "20px", bottom: "20px", left: "20px" } })],
				{ width: 816, height: 1056 },
			);

			const c = resolver.resolve(0, null, null);
			const cs = c.toConstraintSpace();
			return {
				availableInlineSize: cs.availableInlineSize,
				availableBlockSize: cs.availableBlockSize,
				fragmentainerBlockSize: cs.fragmentainerBlockSize,
				blockOffsetInFragmentainer: cs.blockOffsetInFragmentainer,
				blockFragmentationType: cs.blockFragmentationType,
			};
		});
		expect(result.availableInlineSize).toBe(560);
		expect(result.availableBlockSize).toBe(760);
		expect(result.fragmentainerBlockSize).toBe(760);
		expect(result.blockOffsetInFragmentainer).toBe(0);
		expect(result.blockFragmentationType).toBe("page");
	});

	test("isFirst, isVerso, isRecto flags", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const { flowAxes } = await import("/src/layout/flow-axes.js");
			const DEFAULT_SIZE = { width: 816, height: 1056 };
			const resolver = new PageResolver([], DEFAULT_SIZE);

			const c0 = resolver.resolve(0, null, null);
			const c1 = resolver.resolve(1, null, null);
			const firstPage = (writingMode, direction) => {
				const paged = new PageResolver([], DEFAULT_SIZE);
				paged.axes = flowAxes(writingMode, direction);
				const c = paged.resolve(0, null, null);
				return { recto: c.isRecto, left: c.isLeft };
			};
			return {
				c0First: c0.isFirst,
				c0Verso: c0.isVerso,
				c0Recto: c0.isRecto,
				c1First: c1.isFirst,
				c1Verso: c1.isVerso,
				c1Recto: c1.isRecto,
				horizontalRtl: firstPage("horizontal-tb", "rtl"),
				verticalRlLtr: firstPage("vertical-rl", "ltr"),
			};
		});
		expect(result.c0First).toBe(true);
		expect(result.c0Verso).toBe(false);
		expect(result.c0Recto).toBe(true);
		expect(result.c1First).toBe(false);
		expect(result.c1Verso).toBe(true);
		expect(result.c1Recto).toBe(false);
		// CSS Page 3 §3.3: a right-to-left progression starts on a left page.
		expect(result.horizontalRtl).toEqual({ recto: true, left: true });
		expect(result.verticalRlLtr).toEqual({ recto: true, left: true });
	});
});

test.describe("PageResolver constructor with plain objects", () => {
	test("empty array falls back to default size", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const DEFAULT_SIZE = { width: 816, height: 1056 };
			const resolver = new PageResolver([], DEFAULT_SIZE);
			const c = resolver.resolve(0, null, null);
			return { contentArea: c.contentArea, margins: c.margins };
		});
		expect(result.margins).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
		expect(result.contentArea).toEqual({ inlineSize: 816, blockSize: 1056 });
	});

	test("universal rule with named size 'A4'", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver(
				[{ size: "A4" }],
				{ width: 816, height: 1056 },
			);
			const c = resolver.resolve(0, null, null);
			return { inlineSize: c.pageBoxSize.inlineSize, blockSize: c.pageBoxSize.blockSize };
		});
		expect(result.inlineSize).toBeCloseTo(210 * 96 / 25.4);
		expect(result.blockSize).toBeCloseTo(297 * 96 / 25.4);
	});

	test("named page + node.page lookup", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver(
				[
					{ size: "210mm 297mm" },
					{ name: "chapter", size: "148mm 210mm" },
				],
				{ width: 816, height: 1056 },
			);
			const rootNode = { children: [{ page: "chapter", children: [] }] };
			const c = resolver.resolve(0, rootNode, null);
			return { namedPage: c.namedPage, inlineSize: c.pageBoxSize.inlineSize };
		});
		expect(result.namedPage).toBe("chapter");
		expect(result.inlineSize).toBeCloseTo(148 * 96 / 25.4);
	});

	test(":first pseudo matches only page 0", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([
				{ size: "500px 500px" },
				{
					pseudo: ["first"],
					size: "300px 300px",
				},
			]);
			const p0 = resolver.resolve(0, null, null).pageBoxSize.inlineSize;
			const p1 = resolver.resolve(1, null, null).pageBoxSize.inlineSize;
			return { p0, p1 };
		});
		expect(result.p0).toBe(300);
		expect(result.p1).toBe(500);
	});

	test(":nth(2n+1) matches odd pages", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parseAnPlusB } = await import("/src/styles/an-plus-b.js");
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([
				{ size: "500px 500px" },
				{
					nth: parseAnPlusB("2n+1"),
					size: "300px 300px",
				},
			]);
			return [0, 1, 2, 3].map(
				(i) => resolver.resolve(i, null, null).pageBoxSize.inlineSize,
			);
		});
		expect(result).toEqual([300, 500, 300, 500]);
	});

	test(":blank pseudo matches only blank pages", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([
				{ size: "500px 500px" },
				{
					pseudo: ["blank"],
					size: "200px 200px",
				},
			]);
			const blank = resolver.resolve(0, null, null, true).pageBoxSize.inlineSize;
			const normal = resolver.resolve(0, null, null, false).pageBoxSize.inlineSize;
			return { blank, normal };
		});
		expect(result.blank).toBe(200);
		expect(result.normal).toBe(500);
	});

	test("mixed margin longhands — unset sides default to 0", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([
				{
					size: "800px 1000px",
					margin: { top: "50px", left: "40px" },
				},
			]);
			const c = resolver.resolve(0, null, null);
			return c.margins;
		});
		expect(result).toEqual({ top: 50, right: 0, bottom: 0, left: 40 });
	});

	test("CSS length units resolve to px", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([
				{
					size: "210mm 297mm",
					margin: { top: "10mm", right: "10mm", bottom: "10mm", left: "10mm" },
				},
			]);
			const c = resolver.resolve(0, null, null);
			return {
				pageBoxSize: c.pageBoxSize,
				margins: c.margins,
			};
		});
		const width = expect.closeTo(210 * 96 / 25.4);
		const height = expect.closeTo(297 * 96 / 25.4);
		expect(result.pageBoxSize).toEqual({ width, height, inlineSize: width, blockSize: height });
		const margin = expect.closeTo(10 * 96 / 25.4);
		expect(result.margins).toEqual({ top: margin, right: margin, bottom: margin, left: margin });
	});

	test("mixed input: PageRule + plain object in the same array", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver(
				[
					new PageRule({ size: "600px 800px" }),
					{ name: "chapter", size: "400px 500px" },
				],
				{ width: 816, height: 1056 },
			);
			const universal = resolver.resolve(0, null, null).pageBoxSize;
			const rootNode = { children: [{ page: "chapter", children: [] }] };
			const named = resolver.resolve(0, rootNode, null).pageBoxSize;
			return { universal, named };
		});
		expect(result.universal).toEqual({ width: 600, height: 800, inlineSize: 600, blockSize: 800 });
		expect(result.named).toEqual({ width: 400, height: 500, inlineSize: 400, blockSize: 500 });
	});

	test("parity: fromStyleSheets vs plain objects produce identical PageConstraints", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");

			const css = `
				@page { size: 210mm 297mm; margin: 20mm; padding: 4mm 5mm; border: 2px solid red; }
				@page :first { margin-top: 40mm; padding-left: 8mm; border-top-width: 7px; }
				@page :left { margin-left: 30mm; }
			`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(css);
			const fromSheet = PageResolver.fromStyleSheets([sheet]);

			const fromData = new PageResolver([
				{
					size: "210mm 297mm",
					margin: { top: "20mm", right: "20mm", bottom: "20mm", left: "20mm" },
					padding: { top: "4mm", right: "5mm", bottom: "4mm", left: "5mm" },
					border: Object.fromEntries(
						["top", "right", "bottom", "left"].map((side) => [
							side,
							{ width: "2px", style: "solid", color: "red" },
						]),
					),
				},
				{
					pseudo: ["first"],
					margin: { top: "40mm" },
					padding: { left: "8mm" },
					border: { top: { width: "7px" } },
				},
				{
					pseudo: ["left"],
					margin: { left: "30mm" },
				},
			]);

			const snapshot = (r, i) => {
				const c = r.resolve(i, null, null);
				return {
					pageBoxSize: c.pageBoxSize,
					margins: c.margins,
					padding: c.padding,
					borderWidths: c.borderWidths,
					contentArea: c.contentArea,
					isFirst: c.isFirst,
					isVerso: c.isVerso,
				};
			};

			return [0, 1, 2, 3].map((i) => ({
				sheet: snapshot(fromSheet, i),
				data: snapshot(fromData, i),
			}));
		});
		for (const row of result) {
			expect(row.data).toEqual(row.sheet);
		}
	});

	test("plain objects are accepted by the constructor", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const resolver = new PageResolver([
				{ name: null, pseudo: ["first"], size: "500px 500px" },
			]);
			return resolver.pageRules.map((r) => r.size);
		});
		expect(result).toEqual(["500px 500px"]);
	});

	test("plain objects preserve absent and explicit page counter directives", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const absent = new PageResolver([]).resolve(0, null, null);
			const resolver = new PageResolver([
				{ counterReset: "none", counterIncrement: "page 0" },
			]);
			const rule = resolver.pageRules[0];
			const resolved = resolver.resolve(0, null, null);
			return {
				absent: {
					counterReset: absent.counterReset,
					counterIncrement: absent.counterIncrement,
				},
				rule: {
					counterReset: rule.counterReset,
					counterIncrement: rule.counterIncrement,
				},
				resolved: {
					counterReset: resolved.counterReset,
					counterIncrement: resolved.counterIncrement,
				},
			};
		});

		expect(result.absent).toEqual({ counterReset: null, counterIncrement: null });
		expect(result.rule).toEqual({ counterReset: "none", counterIncrement: "page 0" });
		expect(result.resolved).toEqual({ counterReset: "none", counterIncrement: "page 0" });
	});
});

test.describe("PageResolver.fromStyleSheets", () => {
	test("extracts PageRules from a CSSStyleSheet", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				@page chapter:first { size: A4; margin: 10mm 20mm; }
				@page :left { margin-left: 30mm; }
			`);
			return PageResolver.fromStyleSheets([sheet]).pageRules;
		});
		expect(result).toHaveLength(2);
		expect(result[0].name).toBe("chapter");
		expect(result[0].pseudo).toEqual(["first"]);
		expect(result[0].size).toBe("a4");
		expect(result[0].margin.top).toBe("10mm");
		expect(result[0].margin.left).toBe("20mm");
		expect(result[1].name).toBe(null);
		expect(result[1].pseudo).toEqual(["left"]);
		expect(result[1].margin.left).toBe("30mm");
	});

	test("extracts page counter directives without conflating absent and none", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				@page { counter-reset: chapter 2; }
				@page :first { counter-reset: none; counter-increment: page 0 chapter 2; }
				@page :left { size: A4; }
			`);
			const resolver = PageResolver.fromStyleSheets([sheet]);
			return {
				rules: resolver.pageRules.map((rule) => ({
					counterReset: rule.counterReset,
					counterIncrement: rule.counterIncrement,
				})),
				first: {
					counterReset: resolver.resolve(0, null, null).counterReset,
					counterIncrement: resolver.resolve(0, null, null).counterIncrement,
				},
			};
		});

		expect(result.rules).toEqual([
			{ counterReset: "chapter 2", counterIncrement: null },
			{ counterReset: "none", counterIncrement: "page 0 chapter 2" },
			{ counterReset: null, counterIncrement: null },
		]);
		expect(result.first).toEqual({
			counterReset: "none",
			counterIncrement: "page 0 chapter 2",
		});
	});
});

test.describe("parseNumeric", () => {
	test("parses px", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parseNumeric } = await import("/src/styles/css-values.js");
			return parseNumeric("100px").to("px").value;
		});
		expect(result).toBe(100);
	});

	test("parses in", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parseNumeric } = await import("/src/styles/css-values.js");
			return parseNumeric("1in").to("px").value;
		});
		expect(result).toBe(96);
	});

	test("parses cm", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parseNumeric } = await import("/src/styles/css-values.js");
			return parseNumeric("2.54cm").to("px").value;
		});
		expect(Math.abs(result - 96) < 0.01).toBeTruthy();
	});

	test("parses mm", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parseNumeric } = await import("/src/styles/css-values.js");
			return parseNumeric("25.4mm").to("px").value;
		});
		expect(Math.abs(result - 96) < 0.01).toBeTruthy();
	});

	test("parses pt", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parseNumeric } = await import("/src/styles/css-values.js");
			return parseNumeric("72pt").to("px").value;
		});
		expect(result).toBe(96);
	});

	test("parses bare number as px", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parseNumeric } = await import("/src/styles/css-values.js");
			return parseNumeric("50").to("px").value;
		});
		expect(result).toBe(50);
	});

	test("parses calc expressions", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parseNumeric } = await import("/src/styles/css-values.js");
			return parseNumeric("calc(1in + 2mm)").to("px").value;
		});
		expect(Math.abs(result - (96 + (2 * 96) / 25.4)) < 0.01).toBeTruthy();
	});

	test("returns null for invalid", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { parseNumeric } = await import("/src/styles/css-values.js");
			return parseNumeric("abc");
		});
		expect(result).toBe(null);
	});

	test("without CSS Typed OM, reads percentages, negative and relative lengths", async ({ page }) => {
		const result = await page.evaluate(async () => {
			delete window.CSSNumericValue;
			delete window.CSSUnitValue;
			const { toPx } = await import("/src/styles/css-values.js");
			return ["10%", "-0.5in", "-10%", "2em", "1pc", "abc"].map((value) => toPx(value, { percentBase: 300 }));
		});
		expect(result).toEqual([30, -48, -30, 32, 16, null]);
	});
});

test.describe("getNamedPage", () => {
	test("returns page property from node", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getNamedPage } = await import("/src/resolvers/page-resolver.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");
			return getNamedPage(blockNode({ page: "cover" }));
		});
		expect(result).toBe("cover");
	});

	test("returns null for node with no page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getNamedPage } = await import("/src/resolvers/page-resolver.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");
			return getNamedPage(blockNode());
		});
		expect(result).toBe(null);
	});

	test("returns null for null node", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getNamedPage } = await import("/src/resolvers/page-resolver.js");
			return getNamedPage(null);
		});
		expect(result).toBe(null);
	});
});

test.describe("resolveNamedPageForBreakToken", () => {
	test("returns first child page when no break token", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { resolveNamedPageForBreakToken } = await import("/src/resolvers/page-resolver.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const root = blockNode({
				children: [blockNode({ page: "cover" }), blockNode({ page: "chapter" })],
			});
			return resolveNamedPageForBreakToken(root, null);
		});
		expect(result).toBe("cover");
	});

	test("returns null when first child has no page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { resolveNamedPageForBreakToken } = await import("/src/resolvers/page-resolver.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const root = blockNode({
				children: [blockNode(), blockNode()],
			});
			return resolveNamedPageForBreakToken(root, null);
		});
		expect(result).toBe(null);
	});

	test("returns page of isBreakBefore child", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { resolveNamedPageForBreakToken } = await import("/src/resolvers/page-resolver.js");
			const { BlockBreakToken } = await import("/src/fragmentation/tokens.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const childB = blockNode({ debugName: "B", page: "chapter" });
			const root = blockNode({
				children: [blockNode({ debugName: "A" }), childB],
			});

			const bt = new BlockBreakToken(root);
			const childBT = BlockBreakToken.createBreakBefore(childB, true);
			bt.childBreakTokens.push(childBT);

			return resolveNamedPageForBreakToken(root, bt);
		});
		expect(result).toBe("chapter");
	});

	test("returns page of next sibling when break inside a child", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { resolveNamedPageForBreakToken } = await import("/src/resolvers/page-resolver.js");
			const { BlockBreakToken } = await import("/src/fragmentation/tokens.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const childA = blockNode({ debugName: "A", blockSize: 200 });
			const childB = blockNode({ debugName: "B", page: "appendix" });
			const root = blockNode({
				children: [childA, childB],
			});

			const bt = new BlockBreakToken(root);
			const childAToken = new BlockBreakToken(childA);
			childAToken.consumedBlockSize = 100;
			bt.childBreakTokens.push(childAToken);

			return resolveNamedPageForBreakToken(root, bt);
		});
		expect(result).toBe("appendix");
	});

	test("inherits the named page of the box the break is inside", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { resolveNamedPageForBreakToken } = await import("/src/resolvers/page-resolver.js");
			const { BlockBreakToken } = await import("/src/fragmentation/tokens.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			// A section that continues onto the next page: the box starting that
			// page is a paragraph with no page of its own.
			const first = blockNode({ debugName: "p1", blockSize: 200 });
			const second = blockNode({ debugName: "p2" });
			const section = blockNode({
				debugName: "section",
				page: "chapter",
				children: [first, second],
			});
			const root = blockNode({ children: [section] });

			const bt = new BlockBreakToken(root);
			const sectionToken = new BlockBreakToken(section);
			const firstToken = new BlockBreakToken(first);
			firstToken.consumedBlockSize = 100;
			sectionToken.childBreakTokens.push(firstToken);
			bt.childBreakTokens.push(sectionToken);

			return resolveNamedPageForBreakToken(root, bt);
		});
		expect(result).toBe("chapter");
	});

	test("drops the inherited name once the walk leaves the named box", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { resolveNamedPageForBreakToken } = await import("/src/resolvers/page-resolver.js");
			const { BlockBreakToken } = await import("/src/fragmentation/tokens.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			// The section is finished; the next box is its unnamed sibling.
			const paragraph = blockNode({ debugName: "p", blockSize: 200 });
			const section = blockNode({
				debugName: "section",
				page: "chapter",
				children: [paragraph],
			});
			const after = blockNode({ debugName: "after" });
			const root = blockNode({ children: [section, after] });

			const bt = new BlockBreakToken(root);
			const sectionToken = new BlockBreakToken(section);
			sectionToken.childBreakTokens.push(BlockBreakToken.createBreakBefore(paragraph, true));
			bt.childBreakTokens.push(sectionToken);

			return resolveNamedPageForBreakToken(root, bt);
		});
		expect(result).toBe("chapter");
	});

	test("a break before an unnamed box after the section is not named", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { resolveNamedPageForBreakToken } = await import("/src/resolvers/page-resolver.js");
			const { BlockBreakToken } = await import("/src/fragmentation/tokens.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const paragraph = blockNode({ debugName: "p", blockSize: 200 });
			const section = blockNode({
				debugName: "section",
				page: "chapter",
				children: [paragraph],
			});
			const after = blockNode({ debugName: "after" });
			const root = blockNode({ children: [section, after] });

			const bt = new BlockBreakToken(root);
			bt.childBreakTokens.push(BlockBreakToken.createBreakBefore(after, true));

			return resolveNamedPageForBreakToken(root, bt);
		});
		expect(result).toBe(null);
	});

	test("a nested named box wins over the section it is inside", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { resolveNamedPageForBreakToken } = await import("/src/resolvers/page-resolver.js");
			const { BlockBreakToken } = await import("/src/fragmentation/tokens.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const inner = blockNode({ debugName: "figure", page: "plate", blockSize: 200 });
			const section = blockNode({
				debugName: "section",
				page: "chapter",
				children: [inner],
			});
			const root = blockNode({ children: [section] });

			const bt = new BlockBreakToken(root);
			const sectionToken = new BlockBreakToken(section);
			const innerToken = new BlockBreakToken(inner);
			innerToken.consumedBlockSize = 100;
			sectionToken.childBreakTokens.push(innerToken);
			bt.childBreakTokens.push(sectionToken);

			return resolveNamedPageForBreakToken(root, bt);
		});
		expect(result).toBe("plate");
	});
});

test.describe("Named page forced breaks", () => {
	test("forces break when page property changes between siblings", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const root = blockNode({
				children: [
					blockNode({ debugName: "A", blockSize: 50, page: "cover" }),
					blockNode({ debugName: "B", blockSize: 50, page: "chapter" }),
					blockNode({ debugName: "C", blockSize: 50, page: "chapter" }),
				],
			});

			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 1000,
					fragmentainerBlockSize: 1000,
					blockFragmentationType: "page",
				}),
			);
			return {
				length: pages.length,
				page0Children: pages[0].childFragments.length,
				page1Children: pages[1].childFragments.length,
			};
		});
		expect(result.length).toBe(2);
		expect(result.page0Children).toBe(1);
		expect(result.page1Children).toBe(2);
	});

	test("forces break when changing from named to null", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const root = blockNode({
				children: [
					blockNode({ debugName: "A", blockSize: 50, page: "cover" }),
					blockNode({ debugName: "B", blockSize: 50 }),
				],
			});

			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 1000,
					fragmentainerBlockSize: 1000,
					blockFragmentationType: "page",
				}),
			);
			return pages.length;
		});
		expect(result).toBe(2);
	});

	test("forces break when changing from null to named", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const root = blockNode({
				children: [
					blockNode({ debugName: "A", blockSize: 50 }),
					blockNode({ debugName: "B", blockSize: 50, page: "chapter" }),
				],
			});

			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 1000,
					fragmentainerBlockSize: 1000,
					blockFragmentationType: "page",
				}),
			);
			return pages.length;
		});
		expect(result).toBe(2);
	});

	test("no break when both siblings have same page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const root = blockNode({
				children: [
					blockNode({ debugName: "A", blockSize: 50, page: "chapter" }),
					blockNode({ debugName: "B", blockSize: 50, page: "chapter" }),
				],
			});

			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 1000,
					fragmentainerBlockSize: 1000,
					blockFragmentationType: "page",
				}),
			);
			return pages.length;
		});
		expect(result).toBe(1);
	});

	test("no break when both siblings have null page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const root = blockNode({
				children: [
					blockNode({ debugName: "A", blockSize: 50 }),
					blockNode({ debugName: "B", blockSize: 50 }),
				],
			});

			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 1000,
					fragmentainerBlockSize: 1000,
					blockFragmentationType: "page",
				}),
			);
			return pages.length;
		});
		expect(result).toBe(1);
	});

	test("forced break token has isForcedBreak = true", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const root = blockNode({
				children: [
					blockNode({ debugName: "A", blockSize: 50, page: "cover" }),
					blockNode({ debugName: "B", blockSize: 50, page: "chapter" }),
				],
			});

			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 1000,
					fragmentainerBlockSize: 1000,
					blockFragmentationType: "page",
				}),
			);
			return pages[0].breakToken.childBreakTokens[0].isForcedBreak;
		});
		expect(result).toBe(true);
	});
});

test.describe("createFragments with PageResolver", () => {
	test("resolves page sizes dynamically", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const DEFAULT_SIZE = { width: 600, height: 1000 };
			const M0 = { top: "0px", right: "0px", bottom: "0px", left: "0px" };
			const resolver = new PageResolver([new PageRule({ size: "600px 1000px", margin: M0 })], DEFAULT_SIZE);

			const root = blockNode({
				children: [blockNode({ blockSize: 800 }), blockNode({ blockSize: 800 })],
			});

			const pages = createFragments(root, resolver);
			return {
				length: pages.length,
				hasConstraints: !!pages[0].constraints,
				inlineSize: pages[0].constraints.contentArea.inlineSize,
			};
		});
		expect(result.length).toBe(2);
		expect(result.hasConstraints).toBe(true);
		expect(result.inlineSize).toBe(600);
	});

	test("uses named page sizes for different pages", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { PageRule, PageResolver } = await import("/src/resolvers/page-resolver.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const M0 = { top: "0px", right: "0px", bottom: "0px", left: "0px" };
				const resolver = new PageResolver(
				[new PageRule({ size: "600px 200px", margin: M0 }), new PageRule({ name: "wide", size: "800px 200px", margin: M0 })],
				{ width: 600, height: 200 },
			);

			const root = blockNode({
				children: [
					blockNode({ debugName: "narrow", blockSize: 50 }),
					blockNode({ debugName: "wide-content", blockSize: 50, page: "wide" }),
				],
			});

			const pages = createFragments(root, resolver);
			return {
				length: pages.length,
				page0Inline: pages[0].constraints.contentArea.inlineSize,
				page1Inline: pages[1].constraints.contentArea.inlineSize,
				page1Named: pages[1].constraints.namedPage,
			};
		});
		expect(result.length).toBe(2);
		expect(result.page0Inline).toBe(600);
		expect(result.page1Inline).toBe(800);
		expect(result.page1Named).toBe("wide");
	});

	test("accepts a plain ConstraintSpace (no resolver)", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { blockNode } = await import("/test/fixtures/nodes.js");

			const root = blockNode({
				children: [blockNode({ blockSize: 50 })],
			});

			const pages = createFragments(
				root,
				new ConstraintSpace({
					availableInlineSize: 600,
					availableBlockSize: 200,
					fragmentainerBlockSize: 200,
					blockFragmentationType: "page",
				}),
			);
			return {
				length: pages.length,
				constraints: pages[0].constraints,
			};
		});
		expect(result.length).toBe(1);
		// No resolver to describe the fragmentainer, so the constraints are
		// synthesized from the constraint space.
		expect(result.constraints).toEqual({ contentArea: { inlineSize: 600, blockSize: 200 } });
	});
});


test("preserves per-property important and layer priority for extracted page rules", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { PageResolver } = await import("/src/resolvers/page-resolver.js");
		const resolver = new PageResolver([
			{ margin: { top: "12px", left: "15px" }, counterIncrement: "page -2", important: { "margin-top": true, "counter-increment": true }, layer: "base", layerOrder: 0 },
			{ pseudo: ["first"], margin: { top: "23px", left: "25px" }, counterIncrement: "page 3", important: { "margin-top": true, "counter-increment": true }, layer: "overrides", layerOrder: 1 },
			{ pseudo: ["first"], margin: { left: "revert-layer" }, layer: "overrides", layerOrder: 1 },
		]);
		const constraints = resolver.resolve(0, null, null);
		return { margins: constraints.margins, increment: constraints.counterIncrement };
	});
	expect(result).toEqual({ margins: { top: 12, right: 0, bottom: 0, left: 15 }, increment: "page -2" });
});

test("orders nested page layers by their hierarchical rank", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { PageResolver } = await import("/src/resolvers/page-resolver.js");
		const topLevel = new PageResolver([
			{ margin: { top: "15px" }, layer: "a.child", layerOrder: [0, 0] },
			{ margin: { top: "25px" }, layer: "b", layerOrder: [1] },
		]);
		const important = new PageResolver([
			{
				margin: { top: "15px" },
				important: { "margin-top": true },
				layer: "a.child",
				layerOrder: [0, 0],
			},
			{
				margin: { top: "25px" },
				important: { "margin-top": true },
				layer: "b",
				layerOrder: [1],
			},
		]);
		const parent = new PageResolver([
			{ margin: { top: "15px" }, layer: "theme.child", layerOrder: [0, 0] },
			{ margin: { top: "25px" }, layer: "theme", layerOrder: [0] },
		]);
		return {
			topLevel: topLevel.resolve(0, null, null).margins.top,
			important: important.resolve(0, null, null).margins.top,
			parent: parent.resolve(0, null, null).margins.top,
		};
	});
	expect(result).toEqual({ topLevel: 25, important: 15, parent: 25 });
});


test("reads the layers and importance of @page rules from their stylesheets", async ({ page }) => {
	const margins = await page.evaluate(async () => {
		const { PageResolver } = await import("/src/resolvers/page-resolver.js");
		const sheets = [
			`@layer low, high;
			@page { margin-top: 1px; margin-right: 1px !important; }`,
			`@layer high { @page { margin: 2px; margin-right: 2px !important; margin-bottom: 2px !important; } }
			@layer low { @page :first { margin: 3px; margin-bottom: 3px !important; } }`,
		].map((text) => {
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(text);
			return sheet;
		});
		return PageResolver.fromStyleSheets(sheets).resolve(0, null, null).margins;
	});
	expect(margins).toEqual({ top: 1, right: 2, bottom: 3, left: 2 });
});

test("distinguishes author-origin revert from layer rollback", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { PageResolver } = await import("/src/resolvers/page-resolver.js");
		const reverted = new PageResolver([
			{ margin: { top: "11px" }, layer: "base", layerOrder: [0] },
			{ pseudo: ["first"], margin: { top: "revert" } },
		]);
		const layerReverted = new PageResolver([
			{ margin: { top: "11px" }, layer: "base", layerOrder: [0] },
			{ pseudo: ["first"], margin: { top: "22px" }, layer: "override", layerOrder: [1] },
			{ pseudo: ["first"], margin: { top: "revert-layer" }, layer: "override", layerOrder: [1] },
		]);
		return {
			revert: reverted.resolve(0, null, null).margins.top,
			revertLayer: layerReverted.resolve(0, null, null).margins.top,
		};
	});
	expect(result).toEqual({ revert: 0, revertLayer: 11 });
});

test("resolves initial, unset and inherit in the page context to the initial value", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { PageResolver } = await import("/src/resolvers/page-resolver.js");
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			@page { size: 300px 200px; margin: 10px; border: 5px solid; counter-reset: chapter 3; }
			@page :first { border-top-style: initial; border-left-style: unset; border-right-style: inherit; }
			@page :first { margin-top: initial; margin-left: unset; margin-right: inherit; counter-reset: unset; }
		`);
		const resolver = PageResolver.fromStyleSheets([sheet]);
		const first = resolver.resolve(0, null, null);
		const second = resolver.resolve(1, null, null);
		return {
			first: { borders: first.borderWidths, margins: first.margins, counterReset: first.counterReset },
			second: { borders: second.borderWidths, margins: second.margins, counterReset: second.counterReset },
		};
	});
	expect(result.first).toEqual({
		borders: { top: 0, right: 0, bottom: 5, left: 0 },
		margins: { top: 0, right: 0, bottom: 10, left: 0 },
		counterReset: null,
	});
	expect(result.second).toEqual({
		borders: { top: 5, right: 5, bottom: 5, left: 5 },
		margins: { top: 10, right: 10, bottom: 10, left: 10 },
		counterReset: "chapter 3",
	});
});

test("page names on inline-level boxes and inside them make no breaks", async ({ page }) => {
	const flows = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const styles = new CSSStyleSheet();
		styles.replaceSync("@page { size: 300px 200px } .ib { display: inline-block } .a { page: a } .b { page: b }");
		return [
			'<div class="ib a">1</div> <div class="ib b">2</div>',
			'<span class="a">1</span> <span class="b">2</span>',
			'<p style="break-after: page">1</p><div class="ib"><p class="b">2</p></div><p class="b">3</p>',
			'<p style="break-after: page">1</p><div class="ib a">2</div> <div class="ib b">3</div>',
			'<p class="b">1</p>2 <i>3</i> 4<p>5</p>',
			'<p>1</p><span><p class="b">2</p></span><p>3</p>',
		].map((html) => {
			const template = document.createElement("template");
			template.innerHTML = html;
			const flow = new Fragmenter(template.content, { styles: [styles] });
			return [...flow].map((el) => el.textContent.replace(/\s/g, ""));
		});
	});
	expect(flows).toEqual([["12"], ["12"], ["1", "2", "3"], ["1", "23"], ["1", "2345"], ["1", "2", "3"]]);
});
