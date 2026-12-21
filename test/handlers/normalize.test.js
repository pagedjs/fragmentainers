import { test, expect } from "../browser-fixture.js";

test.describe("EmulatePrintPixelRatio line-height ratio computation", () => {
	test("flooredLh / fontSize produces a unitless ratio in the expected range", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { getLineHeight, setTargetDevicePixelRatio } = await import("/src/measurement/line-box.js");

			const div = document.createElement("div");
			div.style.cssText = "font-size:16px;line-height:normal;width:50px";
			div.textContent = "x x x x x x x x x x";
			document.body.appendChild(div);

			setTargetDevicePixelRatio(1);
			const flooredLh = getLineHeight(div);
			const fontSize = 16;
			const ratio = flooredLh / fontSize;

			div.remove();
			return { flooredLh, ratio };
		});

		// Ratio should be ~1.1-1.3 for typical fonts
		expect(result.ratio).toBeGreaterThan(1.0);
		expect(result.ratio).toBeLessThan(1.5);
		// flooredLh should be an integer at DPR 1
		expect(result.flooredLh).toBe(Math.floor(result.flooredLh));
	});

	test("applying the ratio as line-height produces the floored height per line", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { getLineHeight, measureLines, setTargetDevicePixelRatio } = await import("/src/measurement/line-box.js");

			const div = document.createElement("div");
			div.style.cssText = "font-size:16px;line-height:normal;width:50px";
			div.textContent = "x x x x x x x x x x";
			document.body.appendChild(div);

			setTargetDevicePixelRatio(1);
			const flooredLh = getLineHeight(div);
			const ratio = flooredLh / 16;

			div.style.lineHeight = String(ratio);

			const measured = measureLines(div);
			const totalHeight = div.getBoundingClientRect().height;

			div.remove();
			return { flooredLh, ratio, measuredLh: measured.lineHeight, totalHeight, lines: measured.count };
		});

		if (result.measuredLh > 0) {
			expect(Math.abs(result.measuredLh - result.flooredLh)).toBeLessThan(1);
		}
		expect(Math.abs(result.totalHeight - result.lines * result.flooredLh)).toBeLessThan(2);
	});

	test("different fonts produce different ratios", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getLineHeight, setTargetDevicePixelRatio } = await import("/src/measurement/line-box.js");
			setTargetDevicePixelRatio(1);

			function measureRatio(fontFamily) {
				const div = document.createElement("div");
				div.style.cssText = `font-size:16px;line-height:normal;width:50px;font-family:${fontFamily}`;
				div.textContent = "x x x x x x x x x x";
				document.body.appendChild(div);
				const lh = getLineHeight(div);
				div.remove();
				return lh / 16;
			}

			return {
				serif: measureRatio("serif"),
				sansSerif: measureRatio("sans-serif"),
				monospace: measureRatio("monospace"),
			};
		});

		for (const key of ["serif", "sansSerif", "monospace"]) {
			expect(result[key]).toBeGreaterThan(0.9);
			expect(result[key]).toBeLessThan(1.5);
		}
	});

	test("ratio is consistent across font sizes for the same font family", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getLineHeight, setTargetDevicePixelRatio } = await import("/src/measurement/line-box.js");
			setTargetDevicePixelRatio(1);

			function measureRatio(fontSize) {
				const div = document.createElement("div");
				div.style.cssText = `font-size:${fontSize}px;line-height:normal;width:50px;font-family:serif`;
				div.textContent = "x x x x x x x x x x";
				document.body.appendChild(div);
				const lh = getLineHeight(div);
				div.remove();
				return lh / fontSize;
			}

			return {
				at12: measureRatio(12),
				at16: measureRatio(16),
				at20: measureRatio(20),
				at24: measureRatio(24),
			};
		});

		const values = Object.values(result);
		const min = Math.min(...values);
		const max = Math.max(...values);
		expect(max - min).toBeLessThan(0.15);
	});
});

test.describe("EmulatePrintPixelRatio sheet", () => {
	// The pass runs in Blink above DPR 1, and tells Blink by the "Chrome/" token
	// that headless Chromium leaves out.
	test.use({ deviceScaleFactor: 2, userAgent: "Chrome/140.0.0.0" });

	test("is one sheet with every segment's rules, which handler sheets override", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");

			let context;
			class LineHeight extends LayoutHandler {
				init() {
					context = this.context;
					const sheet = new CSSStyleSheet();
					sheet.replaceSync(":where(.b) { line-height: 3; }");
					context.addStyleSheet(sheet);
				}
			}
			const styles = new CSSStyleSheet();
			styles.replaceSync(`
				@page { size: 300px 200px; margin: 0; }
				.a, .b { break-before: page; }
				.a { font-size: 14px; }
				.b { font-size: 20px; }
			`);
			const template = document.createElement("template");
			template.innerHTML = "<p class=\"a\">a</p><p class=\"b\">b</p>".repeat(3);
			const flow = new Fragmenter(template.content, { styles: [styles], handlers: [LineHeight] });
			const elements = [...flow.flow()];
			document.body.append(...elements);
			const lineHeight = (selector) => getComputedStyle(document.querySelector(selector)).lineHeight;
			const result = {
				sheets: context.styleSheets.length,
				a: lineHeight("fragment-container .a"),
				b: lineHeight("fragment-container .b"),
			};
			for (const element of elements) element.remove();
			flow.destroy();
			return result;
		});
		expect(result.sheets).toBe(2);
		expect(result.a).not.toBe("normal");
		expect(result.b).toBe("60px");
	});
});

test.describe("EmulatePrintPixelRatio selectors", () => {
	// The sheet is written only for Blink, which the headless user agent hides.
	test.use({ deviceScaleFactor: 2, userAgent: "Chrome/160.0.0.0" });

	test("a selector list inside :is() stays whole", async ({ page }) => {
		const lineHeights = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(":is(div, section) p { font-size: 30px; font-family: monospace; }");
			document.adoptedStyleSheets.push(sheet);
			const template = document.createElement("template");
			template.innerHTML = "<div>text<p>x</p></div><nav>text</nav>";
			const flow = new Fragmenter(template.content, { styles: [sheet] });
			const [el] = [...flow];
			document.body.append(el);
			return ["div", "nav", "p"].map((name) => getComputedStyle(el.querySelector(name)).lineHeight);
		});
		const [div, nav, p] = lineHeights;
		expect(div).toBe(nav);
		expect(p).not.toBe(nav);
	});
});
