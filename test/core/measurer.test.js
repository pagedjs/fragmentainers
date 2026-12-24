import { test, expect } from "../browser-fixture.js";

test.describe("Measurer option", () => {
	test("lays out the tree of another measurer, at the width of each page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler, PageResolver } = await import("/src/index.js");
			const { LayoutNode, Measurer } = await import("/src/layout.js");
			const calls = [];

			class Marker extends LayoutHandler {
				prepareContent({ content }) {
					calls.push("prepareContent");
					content.append(document.createElement("p"));
				}
				beforeMeasure() {
					calls.push("beforeMeasure");
				}
			}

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
					return 60;
				}
			}

			class CountingMeasurer extends Measurer {
				async load({ timeout }) {
					calls.push(`load ${timeout}`);
				}
				createRoot() {
					calls.push(`createRoot ${this.content.children.length}`);
					const boxes = [...this.content.children].map((element) => new Box(element));
					const root = new Box(this.content, boxes);
					for (const node of [root, ...boxes]) node.context = this.context;
					return root;
				}
				applyConstraintSpace({ availableInlineSize }, { breakToken }) {
					calls.push(`measure ${availableInlineSize} ${breakToken !== null}`);
				}
				release() {
					calls.push("release");
					return super.release();
				}
			}

			const sheet = new CSSStyleSheet();
			sheet.replaceSync("@page { size: 200px 100px; margin: 0 } @page :first { margin: 0 25px }");
			const content = document.createElement("div");
			content.innerHTML = "<p></p><p></p>";
			const flow = new Fragmenter(content, {
				styles: [sheet],
				resolver: PageResolver.fromStyleSheets([sheet]),
				handlers: [Marker],
				measurer: CountingMeasurer,
			});
			await flow.preload({ timeout: 5 });
			const isExposed = flow.measurer instanceof CountingMeasurer;
			const { fragments } = flow.flow();
			const elements = fragments.flatMap(({ childFragments }) => childFragments.map(({ node }) => node.element));
			const isSource = elements.every((element) => element.parentNode === content);
			flow.destroy();
			return { calls, pages: fragments.length, isSource, isExposed };
		});

		expect(result.calls).toEqual([
			"prepareContent",
			"load 5",
			"beforeMeasure",
			"createRoot 3",
			"measure 150 false",
			"measure 200 true",
			"release",
			"release",
		]);
		expect(result.pages).toBe(2);
		expect(result.isSource).toBe(true);
		expect(result.isExposed).toBe(true);
	});
});

test.describe("preload()", () => {
	test("loads what handlers add, and prepares the content once", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			let prepared = 0;
			class Picture extends LayoutHandler {
				prepareContent({ content }) {
					prepared++;
					const image = document.createElement("img");
					image.src = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="30" height="40"/>')}`;
					content.append(image);
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<p>Text</p>";
			const flow = new Fragmenter(template.content, { width: 400, height: 400, styles: [], handlers: [Picture] });
			await flow.preload();
			const image = flow.contentRoot.querySelector("img");
			const loaded = image.naturalHeight;
			const pages = flow.flow().fragments.length;
			flow.destroy();
			return { prepared, loaded, pages };
		});

		expect(result).toEqual({ prepared: 1, loaded: 40, pages: 1 });
	});
});
