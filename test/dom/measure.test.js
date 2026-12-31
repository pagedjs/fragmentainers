import { test, expect } from "../browser-fixture.js";

test.describe("measureElementBlockSize", () => {
	test("returns the height of an element with explicit height", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { measureElementBlockSize } = await import("/src/measurement/measure.js");
			const div = document.createElement("div");
			div.style.height = "80px";
			document.body.appendChild(div);
			const height = measureElementBlockSize(div);
			div.remove();
			return height;
		});
		expect(result).toBe(80);
	});

	test("includes padding and border in the measurement", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { measureElementBlockSize } = await import("/src/measurement/measure.js");
			const div = document.createElement("div");
			div.style.height = "50px";
			div.style.paddingTop = "10px";
			div.style.paddingBottom = "10px";
			div.style.borderTop = "5px solid black";
			div.style.borderBottom = "5px solid black";
			div.style.boxSizing = "content-box";
			document.body.appendChild(div);
			// content-box: total = height + padding + border = 50 + 20 + 10 = 80
			const height = measureElementBlockSize(div);
			div.remove();
			return height;
		});
		expect(result).toBe(80);
	});
});

test.describe("measureCellContentBlockSize", () => {
	test("includes text nodes and excludes out-of-flow children", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { measureCellContentBlockSize } = await import("/src/measurement/block-size.js");
			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:300px";
			// A cell with leading text (a bare text node), a 40px block child, and a
			// 500px absolutely-positioned child that must not inflate the height.
			container.innerHTML =
				'<div style="position:relative;line-height:20px;font-size:16px;margin:0;padding:0">' +
				"leading text" +
				'<div style="height:40px;margin:0;padding:0"></div>' +
				'<div style="position:absolute;top:0;height:500px;width:10px"></div>' +
				"</div>";
			document.body.appendChild(container);
			const measured = measureCellContentBlockSize(container.firstElementChild, () => 20);
			container.remove();
			return measured;
		});
		// One 20px text line + a 40px block = 60px. >50 proves the text node is
		// counted; <90 proves the 500px out-of-flow child is excluded.
		expect(result).toBeGreaterThan(50);
		expect(result).toBeLessThan(90);
	});
});

test.describe("getLineHeight", () => {
	test("returns an explicit pixel line-height", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getLineHeight } = await import("/src/measurement/line-box.js");
			const div = document.createElement("div");
			div.style.lineHeight = "24px";
			document.body.appendChild(div);
			const lh = getLineHeight(div);
			div.remove();
			return lh;
		});
		expect(result).toBe(24);
	});

	test("returns accurate rendered value when line-height is normal", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getLineHeight } = await import("/src/measurement/line-box.js");
			const div = document.createElement("div");
			div.style.lineHeight = "normal";
			div.style.fontSize = "20px";
			div.textContent = "Hello world";
			document.body.appendChild(div);
			const lh = getLineHeight(div);
			div.remove();
			return lh;
		});
		// Measured from actual rendered line box via getClientRects
		expect(result).toBeGreaterThan(20);
		expect(result).toBeLessThan(40);
	});

	test("returns unitless line-height multiplied by font-size", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getLineHeight } = await import("/src/measurement/line-box.js");
			const div = document.createElement("div");
			div.style.lineHeight = "1.5";
			div.style.fontSize = "20px";
			document.body.appendChild(div);
			const lh = getLineHeight(div);
			div.remove();
			return lh;
		});
		expect(result).toBe(30);
	});

	test("floors line-height: normal at DPR 1", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getLineHeight, setTargetDevicePixelRatio } = await import("/src/measurement/line-box.js");
			setTargetDevicePixelRatio(1);
			const div = document.createElement("div");
			div.style.cssText = "font-size:20px;line-height:normal;width:50px";
			div.textContent = "x x x x x x x x x x";
			document.body.appendChild(div);
			const lh = getLineHeight(div);
			div.remove();
			return lh;
		});
		expect(result).toBe(Math.floor(result));
		expect(result).toBeGreaterThan(20);
	});

	test("returns sub-pixel line-height: normal at DPR 2", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getLineHeight, setTargetDevicePixelRatio } = await import("/src/measurement/line-box.js");
			setTargetDevicePixelRatio(2);
			const div = document.createElement("div");
			div.style.cssText = "font-size:20px;line-height:normal;width:50px";
			div.textContent = "x x x x x x x x x x";
			document.body.appendChild(div);
			const lh = getLineHeight(div);
			div.remove();
			setTargetDevicePixelRatio(1); // restore
			return lh;
		});
		// Raw sub-pixel value at DPR 2 — not necessarily integer
		expect(result).toBeGreaterThan(20);
	});

	test("single-line element uses first line box height", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getLineHeight, setTargetDevicePixelRatio } = await import("/src/measurement/line-box.js");
			setTargetDevicePixelRatio(1);
			const div = document.createElement("div");
			div.style.cssText = "font-size:16px;line-height:normal";
			div.textContent = "Hello";
			document.body.appendChild(div);
			const lh = getLineHeight(div);
			div.remove();
			return lh;
		});
		expect(result).toBe(Math.floor(result));
		expect(result).toBeGreaterThanOrEqual(16);
	});
});

test.describe("measureLines", () => {
	test("counts lines and measures line height for multi-line element", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { measureLines } = await import("/src/measurement/line-box.js");
			const div = document.createElement("div");
			// Use line-height: normal so the gap between getClientRects tops
			// equals the font's natural line height (what measureLines reports).
			div.style.cssText = "font-size:16px;line-height:normal;width:50px";
			div.textContent = "x x x x x x x x x x";
			document.body.appendChild(div);
			const m = measureLines(div);
			div.remove();
			return m;
		});
		expect(result.count).toBeGreaterThan(1);
		expect(result.lineHeight).toBeGreaterThan(16);
		expect(result.lineHeight).toBeLessThan(30);
		expect(result.firstLineHeight).toBeGreaterThan(0);
	});

	test("returns zero lineHeight for single-line element", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { measureLines } = await import("/src/measurement/line-box.js");
			const div = document.createElement("div");
			div.style.cssText = "font-size:16px;line-height:normal";
			div.textContent = "Hello";
			document.body.appendChild(div);
			const m = measureLines(div);
			div.remove();
			return m;
		});
		expect(result.count).toBe(1);
		expect(result.lineHeight).toBe(0);
		expect(result.firstLineHeight).toBeGreaterThan(0);
	});

	test("returns zero count for empty element", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { measureLines } = await import("/src/measurement/line-box.js");
			const div = document.createElement("div");
			document.body.appendChild(div);
			const m = measureLines(div);
			div.remove();
			return m;
		});
		expect(result.count).toBe(0);
		expect(result.lineHeight).toBe(0);
		expect(result.firstLineHeight).toBe(0);
	});

	test("does not count sub/sup/small baseline shifts as extra lines", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { measureLines } = await import("/src/measurement/line-box.js");

			function countLines(html) {
				const div = document.createElement("div");
				div.style.cssText = "font-size:16px;line-height:normal;width:120px";
				div.innerHTML = html;
				document.body.appendChild(div);
				const m = measureLines(div);
				div.remove();
				return m.count;
			}

			// Same words and wrapping; the mixed version only shifts some runs'
			// baselines, which must not inflate the line count.
			const plain = countLines("alpha beta gamma delta epsilon zeta eta theta iota");
			const mixed = countLines(
				"alpha <sub>beta</sub> gamma <small>delta</small> epsilon <sup>zeta</sup> eta theta iota",
			);
			return { plain, mixed };
		});
		expect(result.plain).toBeGreaterThan(1);
		expect(result.mixed).toBe(result.plain);
	});

	test("line height matches getLineHeight for multi-line normal element", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { measureLines, getLineHeight, setTargetDevicePixelRatio } = await import("/src/measurement/line-box.js");
			setTargetDevicePixelRatio(2); // raw values, no floor
			const div = document.createElement("div");
			div.style.cssText = "font-size:16px;line-height:normal;width:50px";
			div.textContent = "x x x x x x x x x x";
			document.body.appendChild(div);
			const measured = measureLines(div);
			const lh = getLineHeight(div);
			div.remove();
			setTargetDevicePixelRatio(1);
			return { measuredLh: measured.lineHeight, getLh: lh };
		});
		expect(result.measuredLh).toBeCloseTo(result.getLh, 1);
	});
});

test.describe("measureItemLines", () => {
	for (const [label, html, count] of [
		["a line with a raised run", 'A note<span style="font-size:8px;vertical-align:12px">1</span> in text', 1],
		[
			"a line with text at its edges",
			'<span style="line-height:60px;vertical-align:top">top</span> <span style="font-size:8px;vertical-align:bottom">end</span>',
			1,
		],
		["a line with an atomic inline that has lines of its own", 'Text <span style="display:inline-block">a<br>b<br>c</span> text', 1],
		["a wrapped line that starts with a padded box", '<a style="padding:16px 0">consectetur</a> consectetur', 2],
		["a wrapped line that starts with a large glyph", 'consectetur consectetur <b style="font-size:40px;line-height:0">ipsum</b>', 3],
		["blank lines in preserved white space", '<span style="white-space:pre-line">a\n\n<b>b\n\nc</b></span>', 5],
		["wrapped generated content", '<q>text</q> text<span style="font-size:8px;vertical-align:12px">1</span>', 3],
	]) {
		test(`counts ${label}`, async ({ page }) => {
			const measured = await page.evaluate(async (html) => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const style = document.createElement("style");
				style.textContent = 'q::before { content: none; } q::after { content: " fourteen-chars twelve-chars"; }';
				const p = document.createElement("p");
				p.style.cssText = "font: 16px/24px monospace; width: 180px; margin: 0;";
				p.innerHTML = html;
				document.body.append(style, p);
				return new ElementLayoutNode(p).children[0].measureLines().count;
			}, html);
			expect(measured).toBe(count);
		});
	}
});

test("a line cut short by an ink offset takes the extent back from the nearest tall line", async ({ page }) => {
	const extents = await page.evaluate(async () => {
		const { computeLineExtents } = await import("/src/measurement/line-box.js");
		return {
			next: computeLineExtents({ inkBlockStarts: [0, 50, 52, 90, 113, 133, 150, 170], inkBlockSizes: [50, 20, 38, 20, 17, 17, 20, 20] }, 20, 190),
			first: computeLineExtents({ inkBlockStarts: [0, 34, 54, 104], inkBlockSizes: [36, 20, 50, 20] }, 20, 110),
		};
	});
	expect(extents.next).toEqual([50, 20, 20, 20, 20, 20, 20, 20]);
	expect(extents.first).toEqual([20, 20, 50, 20]);
});

test("lines keep their extents when the line height was measured off a taller line", async ({ page }) => {
	const extents = await page.evaluate(async () => {
		const { computeLineExtents } = await import("/src/measurement/line-box.js");
		return computeLineExtents({ inkBlockStarts: [0, 14, 28, 46, 60], inkBlockSizes: [14, 14, 14, 14, 14] }, 16, 74);
	});
	expect(extents).toEqual([14, 14, 18, 14, 14]);
});

test.describe("setTargetDevicePixelRatio / getTargetDevicePixelRatio", () => {
	test("defaults to devicePixelRatio", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getTargetDevicePixelRatio } = await import("/src/measurement/line-box.js");
			return { targetDpr: getTargetDevicePixelRatio(), deviceDpr: devicePixelRatio };
		});
		expect(result.targetDpr).toBe(result.deviceDpr);
	});

	test("setTargetDevicePixelRatio changes the value and affects getLineHeight", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { getLineHeight, setTargetDevicePixelRatio } = await import("/src/measurement/line-box.js");
			const div = document.createElement("div");
			div.style.cssText = "font-size:16px;line-height:normal;width:50px";
			div.textContent = "x x x x x x x x x x";
			document.body.appendChild(div);

			setTargetDevicePixelRatio(1);
			const atDpr1 = getLineHeight(div);

			setTargetDevicePixelRatio(2);
			const atDpr2 = getLineHeight(div);

			div.remove();
			setTargetDevicePixelRatio(1); // restore
			return { atDpr1, atDpr2 };
		});
		// DPR 1 should be floored integer, DPR 2 raw
		expect(result.atDpr1).toBe(Math.floor(result.atDpr1));
		// Raw value should be >= floored value
		expect(result.atDpr2).toBeGreaterThanOrEqual(result.atDpr1);
	});
});

test.describe("createMeasurer", () => {
	test.describe("charBlockCenter", () => {
		test("returns different centers for characters on different lines", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { createMeasurer } = await import("/src/measurement/line-box.js");
				const div = document.createElement("div");
				div.style.fontFamily = "monospace";
				div.style.fontSize = "16px";
				div.style.lineHeight = "20px";
				div.style.width = "50px";
				div.style.wordBreak = "break-all";
				div.textContent = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
				document.body.appendChild(div);

				const measurer = createMeasurer();
				const textNode = div.firstChild;

				const first = measurer.charBlockCenter(textNode, 0);
				const later = measurer.charBlockCenter(textNode, 20);

				div.remove();
				return { first, later };
			});
			expect(result.first).not.toBe(Infinity);
			expect(result.later).not.toBe(Infinity);
			expect(result.later).toBeGreaterThan(result.first);
		});
	});

	test.describe("offsetAtLine", () => {
		test("returns the flat offset at the start of a given line", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { createMeasurer, measureLines } = await import("/src/measurement/line-box.js");
				const { INLINE_TEXT } = await import("/src/measurement/collect-inlines.js");
				const div = document.createElement("div");
				div.style.fontFamily = "monospace";
				div.style.fontSize = "16px";
				div.style.lineHeight = "20px";
				div.style.width = "50px";
				div.style.wordBreak = "break-all";
				div.textContent = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
				document.body.appendChild(div);

				const textNode = div.firstChild;
				const items = [
					{
						type: INLINE_TEXT,
						startOffset: 0,
						endOffset: div.textContent.length,
						domNode: textNode,
					},
				];

				const measurer = createMeasurer();
				const { boundaries } = measureLines(div);

				const offset = measurer.offsetAtLine(items, boundaries, 1);
				const textLength = div.textContent.length;

				div.remove();
				return { offset, textLength, lineCount: boundaries.length };
			});
			expect(result.lineCount).toBeGreaterThan(1);
			expect(result.offset).not.toBeNull();
			expect(result.offset).toBeGreaterThan(0);
			expect(result.offset).toBeLessThan(result.textLength);
		});

		test("offset lands on the target line and the predecessor is on the previous line", async ({
			page,
		}) => {
			const result = await page.evaluate(async () => {
				const { createMeasurer, measureLines } = await import("/src/measurement/line-box.js");
				const { INLINE_TEXT } = await import("/src/measurement/collect-inlines.js");
				const div = document.createElement("div");
				div.style.fontFamily = "monospace";
				div.style.fontSize = "16px";
				div.style.lineHeight = "20px";
				div.style.width = "80px";
				div.style.wordBreak = "break-all";
				div.textContent = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefgh";
				document.body.appendChild(div);

				const textNode = div.firstChild;
				const items = [
					{
						type: INLINE_TEXT,
						startOffset: 0,
						endOffset: div.textContent.length,
						domNode: textNode,
					},
				];

				const measurer = createMeasurer();
				const { boundaries } = measureLines(div);

				const caretOffset = measurer.offsetAtLine(items, boundaries, 1);
				const centerAtOffset = measurer.charBlockCenter(textNode, caretOffset);
				const centerBefore = measurer.charBlockCenter(textNode, caretOffset - 1);

				div.remove();
				return { caretOffset, centerAtOffset, centerBefore, boundary: boundaries[1] };
			});
			expect(result.caretOffset).toBeGreaterThan(0);
			expect(result.centerAtOffset).toBeGreaterThan(result.boundary);
			expect(result.centerBefore).toBeLessThanOrEqual(result.boundary);
		});

		// Line starts found by `offsetAtLine` against the offsets where the
		// rendered text wraps back to the inline start.
		async function lineStarts(page, { html, style = "" }) {
			return page.evaluate(
				async ({ html: sourceHTML, style: sourceStyle }) => {
					const found = [];
					const wraps = [];
					for (const width of [200, 230, 260, 290, 320]) {
						const { createMeasurer, measureLines } = await import("/src/measurement/line-box.js");
						const { INLINE_TEXT } = await import("/src/measurement/collect-inlines.js");
						const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
						const p = document.createElement("p");
						p.style.cssText = `font: 16px/24px serif; width: ${width}px; margin: 0; ${sourceStyle}`;
						p.innerHTML = sourceHTML;
						document.body.appendChild(p);

						const { items, textContent } = new ElementLayoutNode(p).children[0].inlineItemsData;
						const { boundaries } = measureLines(p);
						const measurer = createMeasurer();
						// The space a line wraps at reports on the next line; layout
						// skips it after the search.
						for (let line = 1; line < boundaries.length; line++) {
							let offset = measurer.offsetAtLine(items, boundaries, line);
							while (textContent[offset] === " ") offset++;
							found.push(offset);
						}

						const range = document.createRange();
						let previousLeft = -Infinity;
						for (const item of items) {
							if (item.type !== INLINE_TEXT) continue;
							for (let local = 0; local < item.endOffset - item.startOffset; local++) {
								range.setStart(item.domNode, local);
								range.setEnd(item.domNode, local + 1);
								const rect = range.getClientRects()[0];
								if (!rect || rect.width === 0) continue;
								if (rect.left < previousLeft) wraps.push(item.startOffset + local);
								previousLeft = rect.left;
							}
						}
						p.remove();
					}
					return { found, wraps };
				},
				{ html, style },
			);
		}

		// Flat offsets of the line starts `offsetAtLine` finds in a 110px
		// paragraph of 12px monospace glyphs, by line index from 1.
		async function boxLineStarts(page, html) {
			return page.evaluate(async (sourceHTML) => {
				const { createMeasurer, measureLines } = await import("/src/measurement/line-box.js");
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const p = document.createElement("p");
				p.style.cssText = "font: 20px/20px monospace; width: 110px; margin: 0;";
				p.innerHTML = sourceHTML;
				document.body.appendChild(p);
				const { items, textContent } = new ElementLayoutNode(p).children[0].inlineItemsData;
				const { boundaries } = measureLines(p);
				const measurer = createMeasurer();
				const starts = [];
				for (let line = 1; line < boundaries.length; line++) {
					starts.push(measurer.offsetAtLine(items, boundaries, line));
				}
				p.remove();
				return { starts, flat: textContent.replaceAll("\uFFFC", "#").replaceAll("\n", "|") };
			}, html);
		}

		const BOX = '<span style="display:inline-block;width:12px;height:10px"></span>';

		test("takes an atomic inline that wraps ahead of the line's first character", async ({ page }) => {
			const result = await boxLineStarts(page, `BBBBBBBBB ${BOX}tail`);
			expect(result.flat).toBe("BBBBBBBBB #tail");
			expect(result.starts).toEqual([10]);
		});

		test("takes the first of several boxes that start the line", async ({ page }) => {
			const result = await boxLineStarts(page, `BBBBBBBBB ${BOX}${BOX}tail`);
			expect(result.flat).toBe("BBBBBBBBB ##tail");
			expect(result.starts).toEqual([10]);
		});

		test("finds a line that holds only a box and its line break", async ({ page }) => {
			const result = await boxLineStarts(page, `BBBBBBBBB ${BOX}<br>tail`);
			expect(result.flat).toBe("BBBBBBBBB #|tail");
			expect(result.starts).toEqual([10, 12]);
		});

		test("finds an empty line between two line breaks", async ({ page }) => {
			const result = await boxLineStarts(page, "one<br><br>two");
			expect(result.flat).toBe("one||two");
			expect(result.starts).toEqual([4, 5]);
		});

		test("leaves a box that ends the previous line on that line", async ({ page }) => {
			const result = await boxLineStarts(page, `BBBBBBBB${BOX} tail<br>${BOX}<br>end`);
			expect(result.flat).toBe("BBBBBBBB# tail|#|end");
			expect(result.starts).toEqual([9, 15, 17]);
		});

		test("steps over collapsed white space between the box and the first character", async ({ page }) => {
			const result = await boxLineStarts(page, `BBBBBBBBB ${BOX}\n\t<b>\n</b>tail`);
			expect(result.flat).toBe("BBBBBBBBB #|\t|tail");
			expect(result.starts[0]).toBe(10);
		});

		const WORDS =
			"lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua".split(
				" ",
			);
		const paragraph = (wrap) => Array.from({ length: 80 }, (_, i) => wrap(WORDS[i % WORDS.length], i)).join(" ");

		test("finds each line start when raised runs sit on the line", async ({ page }) => {
			const result = await lineStarts(page, {
				html: paragraph((word, i) => (i % 4 === 0 ? `${word}<sup style="font-size: 10px">${i}</sup>` : word)),
			});
			expect(result.wraps.length).toBeGreaterThan(4);
			expect(result.found).toEqual(result.wraps);
		});

		test("finds each line start when lowered runs begin a line", async ({ page }) => {
			const result = await lineStarts(page, {
				html: paragraph((word, i) => (i % 4 === 0 ? `<sub style="font-size: 10px">${word}</sub>` : word)),
			});
			expect(result.wraps.length).toBeGreaterThan(4);
			expect(result.found).toEqual(result.wraps);
		});

		test("ends a line after its lowest text and before a large glyph on the next", async ({ page }) => {
			const nextLine = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const p = document.createElement("p");
				p.style.cssText = "font: 16px/20px monospace; width: 210px; margin: 0;";
				p.innerHTML =
					'<span style="display:inline-block;width:10px;height:60px;vertical-align:top"></span>' +
					'<span style="vertical-align:bottom">bottom aligned text</span> ' +
					'<span style="font-size:40px;line-height:0">next</span>';
				document.body.append(p);
				const node = new ElementLayoutNode(p).children[0];
				const offset = node.measurer.offsetAtLine(node.measuredItems, node.lineBoundaries(), 1);
				return node.inlineItemsData.textContent.slice(offset).trim();
			});
			expect(nextLine).toBe("next");
		});

		test("finds each line start across preserved newlines and collapsed spaces", async ({ page }) => {
			const result = await lineStarts(page, {
				html: paragraph((word, i) => (i % 7 === 0 ? `${word}\n` : i % 5 === 0 ? `${word}  ` : word)),
				style: "white-space: pre-line;",
			});
			expect(result.wraps.length).toBeGreaterThan(4);
			expect(result.found).toEqual(result.wraps);
		});
	});
});

test.describe("box measurements", () => {
	for (const count of [15, 20, 1000]) {
		test(`alternating widths only read reached boxes (${count} siblings)`, async ({ page }) => {
			const reads = await page.evaluate(async (count) => {
				const { Fragmenter } = await import("/src/index.js");
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(`
					@page { margin: 0; }
					@page :right { size: 300px 100px; }
					@page :left { size: 200px 100px; }
					body, p { margin: 0; font: 16px/20px monospace; }
				`);
				const template = document.createElement("template");
				template.innerHTML = "<p>Paragraph</p>".repeat(count);
				const measured = new Set();
				for (const [index, p] of [...template.content.children].entries()) {
					const rect = p.getBoundingClientRect.bind(p);
					p.getBoundingClientRect = () => {
						measured.add(index);
						return rect();
					};
				}
				const flow = new Fragmenter(template.content, { styles: [sheet] });
				try {
					flow.next();
					const first = [...measured];
					measured.clear();
					flow.next();
					return [first, [...measured]];
				} finally {
					flow.destroy();
				}
			}, count);
			expect(reads).toEqual([[0, 1, 2, 3, 4], [5, 6, 7, 8, 9]]);
		});
	}

	test("a block-size change reuses the box and probes line positions once", async ({ page }) => {
		const reads = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const { FlowContext } = await import("/src/fragmentation/flow-context.js");
			const verify = FlowContext.verifyBoxes;
			FlowContext.verifyBoxes = false;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				@page { margin: 0; }
				@page :right { size: 300px 100px; }
				@page :left { size: 300px 140px; }
				body, p { margin: 0; font: 16px/20px monospace; }
			`);
			const template = document.createElement("template");
			template.innerHTML = `<p>${"word ".repeat(200)}</p>`;
			const p = template.content.firstChild;
			const flow = new Fragmenter(template.content, { styles: [sheet] });
			const rect = p.getBoundingClientRect.bind(p);
			const lines = window.Range.prototype.getClientRects;
			const bounds = window.Range.prototype.getBoundingClientRect;
			const counts = { boxes: 0, lines: 0, bounds: 0 };
			try {
				window.Range.prototype.getBoundingClientRect = function () {
					if (this.startContainer === p) counts.bounds++;
					return bounds.call(this);
				};
				flow.next();
				p.getBoundingClientRect = () => {
					counts.boxes++;
					return rect();
				};
				window.Range.prototype.getClientRects = function () {
					// Character probes are one character long.
					if (this.startContainer === p.firstChild && this.endOffset - this.startOffset > 1) counts.lines++;
					return lines.call(this);
				};
				flow.next();
				return counts;
			} finally {
				window.Range.prototype.getClientRects = lines;
				window.Range.prototype.getBoundingClientRect = bounds;
				FlowContext.verifyBoxes = verify;
				flow.destroy();
			}
		});
		expect(reads).toEqual({ boxes: 0, lines: 1, bounds: 0 });
	});

	for (const [display, expected] of [
		["block", ["A", "BXCDE", "F"]],
		["none", ["A", "BCDEF"]],
	]) {
		test(`a container query sets display: ${display} on page two`, async ({ page }) => {
			const pages = await page.evaluate(async (display) => {
				const { Fragmenter } = await import("/src/index.js");
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(`
					@page { margin: 0; }
					@page :right { size: 300px 100px; }
					@page :left { size: 200px 100px; }
					body, p, div { margin: 0; font: 16px/20px monospace; }
					section { container-type: inline-size; }
					p:first-child { display: ${display === "block" ? "none" : "block"}; }
					@container (max-width: 250px) { p:first-child { display: ${display}; } }
				`);
				const template = document.createElement("template");
				template.innerHTML = `<section><div style="height:100px">A</div><div>B</div>
					<article><p>X</p><p>C</p><p>D</p><p>E</p></article><div>F</div></section>`;
				const flow = new Fragmenter(template.content, { styles: [sheet] });
				const texts = [...flow].map((el) => el.textContent);
				flow.destroy();
				return texts;
			}, display);
			expect(pages).toEqual(expected);
		});
	}
});
