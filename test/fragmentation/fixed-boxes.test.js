import { test, expect } from "../browser-fixture.js";

test.describe("position: fixed in paged media (browser)", () => {
	test("repeats a nested fixed subtree once before, during and after its segment", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				section + section { break-before: page; }
				.pin { position: fixed; }
			`);
			const template = document.createElement("template");
			template.innerHTML = `
				<section>one</section>
				<section>
					<div><aside class="pin" style="right: 12px !important; bottom: 0">
						<span style="position: fixed">child</span>
					</aside></div>
					<p>two</p>
				</section>
				<section>three</section>
			`;
			const source = template.content.querySelector(".pin");
			const flow = new Fragmenter(template.content, {
				width: 300, height: 200, type: "page", styles: [sheet],
			});
			try {
				const pages = [...flow.flow()];
				const { cloneMap } = flow.fragments[0].node.context;
				return pages.map((page) => {
					const pin = page.querySelector(".pin");
					return {
						pins: page.querySelectorAll(".pin").length,
						children: page.querySelectorAll("span").length,
						parent: pin?.closest("fragment-container") === page,
						position: pin?.style.position,
						right: pin?.style.right,
						priority: pin?.style.getPropertyPriority("right"),
						bottom: pin?.style.bottom,
						insetInlineStart: pin?.style.insetInlineStart,
						insetBlockEnd: pin?.style.insetBlockEnd,
						mapped: cloneMap.get(pin) === source && cloneMap.get(pin.firstElementChild) === source.firstElementChild,
					};
				});
			} finally {
				flow.destroy();
			}
		});
		expect(result).toEqual(Array(3).fill({
			pins: 1, children: 1, parent: true, position: "absolute",
			right: "12px", priority: "important", bottom: "0px", insetInlineStart: "", insetBlockEnd: "", mapped: true,
		}));
	});

	test("does not repeat overridden or hidden fixed boxes in other segments", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				section + section { break-before: page; }
				.pin { position: fixed; }
				.pin { position: static; }
				.static { position: static !important; }
				@media (max-width: 1px) { .inactive { position: fixed; } }
			`);
			const template = document.createElement("template");
			template.innerHTML = `
				<section>one</section>
				<section>
					<div class="pin">A</div>
					<div class="static" style="position: fixed">B</div>
					<div class="inactive">C</div>
					<div style="position: fixed; left: 5px">D</div>
					<div hidden><div class="pin" style="position: fixed">E</div></div>
					<dialog><div style="position: fixed">F</div></dialog>
				</section>
				<section>three</section>
			`;
			const flow = new Fragmenter(template.content, {
				width: 300, height: 200, type: "page", styles: [sheet],
			});
			try {
				return [...flow].map((page) => page.textContent.replace(/\s/g, ""));
			} finally {
				flow.destroy();
			}
		});
		expect(result).toEqual(["oneD", "ABCD", "threeD"]);
	});

	test("does not repeat a box that only a style element in the source makes static", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("p { height: 60px; margin: 0; } i { position: fixed; }");
			const template = document.createElement("template");
			template.innerHTML = "<style>p i { position: static; }</style><p>a</p><p>b<i>x</i></p><p>c</p>";
			const flow = new Fragmenter(template.content, { width: 200, height: 70, type: "page", styles: [sheet] });
			const pages = [...flow].map((element) => element.textContent);
			flow.destroy();
			return pages;
		});
		expect(result).toEqual(["a", "bx", "c"]);
	});

	test("resolves CSS-wide position keywords before repeating in other segments", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				section + section { break-before: page; }
				@layer base { .layered { position: fixed; } }
				.layered { position: revert-layer; }
				.pin { position: fixed; }
				div.unpin { position: unset; }
				div.rolled { position: revert-layer; }
			`);
			const template = document.createElement("template");
			template.innerHTML = `
				<section>one</section>
				<section>
					<div class="layered">A</div>
					<div class="pin unpin">B</div>
					<div class="pin rolled">C</div>
					<div class="pin" style="position: revert-layer">D</div>
				</section>
				<section>three</section>
			`;
			const flow = new Fragmenter(template.content, {
				width: 300, height: 200, type: "page", styles: [sheet],
			});
			try {
				return [...flow].map((page) => page.textContent.replace(/\s/g, ""));
			} finally {
				flow.destroy();
			}
		});
		expect(result).toEqual(["oneAD", "BCAD", "threeAD"]);
	});

	test("header and footer both repeat on every page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");

			const template = document.createElement("template");
			template.innerHTML = `
        <div style="margin: 0; padding: 0;">
          <div style="position: fixed; top: 0; left: 0; right: 0; height: 40px; margin: 0; padding: 0;" class="header"></div>
          <div style="height: 400px; margin: 0; padding: 0;" class="first"></div>
          <div style="position: fixed; bottom: 0; left: 0; right: 0; height: 40px; margin: 0; padding: 0;" class="footer"></div>
          <div style="height: 200px; margin: 0; padding: 0;" class="second"></div>
        </div>
      `;
			const layout = new Fragmenter(template.content, {
				constraintSpace: new ConstraintSpace({
					availableInlineSize: 400,
					availableBlockSize: 400,
					fragmentainerBlockSize: 400,
					blockFragmentationType: FRAGMENTATION_PAGE,
				}),
			});
			const flow = layout.flow();
			const count = flow.fragmentainerCount;

			const pageData = [];
			const elements = [...flow];
			for (const el of elements) {
				document.body.appendChild(el);
				pageData.push({
					hasHeader: el.querySelector(".header") !== null,
					hasFooter: el.querySelector(".footer") !== null,
					hasFirst: el.querySelector(".first") !== null,
					hasSecond: el.querySelector(".second") !== null,
				});
				el.remove();
			}

			layout.destroy();
			return { count, pageData };
		});
		expect(result.count).toBe(2);
		expect(result.pageData).toEqual([
			{ hasHeader: true, hasFooter: true, hasFirst: true, hasSecond: false },
			{ hasHeader: true, hasFooter: true, hasFirst: false, hasSecond: true },
		]);
	});

	test("fixed header and footer overlap full-page content", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");

			const template = document.createElement("template");
			template.innerHTML = `
        <div style="margin: 0; padding: 0;">
          <div class="header" style="position: fixed; top: 0; left: 0; right: 0; height: 20px; margin: 0; padding: 0;"></div>
          <div class="content" style="height: 400px; margin: 0; padding: 0;"></div>
          <div class="footer" style="position: fixed; bottom: 0; left: 0; right: 0; height: 20px; margin: 0; padding: 0;"></div>
        </div>
      `;
			const layout = new Fragmenter(template.content, {
				constraintSpace: new ConstraintSpace({
					availableInlineSize: 400,
					availableBlockSize: 400,
					fragmentainerBlockSize: 400,
					blockFragmentationType: FRAGMENTATION_PAGE,
				}),
			});
			const flow = layout.flow();
			const count = flow.fragmentainerCount;
			const [element] = [...flow];
			document.body.appendChild(element);
			const content = element.querySelector(".content").getBoundingClientRect();
			const header = element.querySelector(".header").getBoundingClientRect();
			const footer = element.querySelector(".footer").getBoundingClientRect();
			element.remove();
			layout.destroy();
			return {
				count,
				contentHeight: content.height,
				headerOffset: header.top - content.top,
				footerOffset: content.bottom - footer.bottom,
			};
		});
		expect(result).toEqual({ count: 1, contentHeight: 400, headerOffset: 0, footerOffset: 0 });
	});

	test("repeats an auto-inset box at its static position from the page it is reached on", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				body { margin: 0; }
				p { height: 50px; margin: 0; }
				section { margin-left: 40px; padding-top: 5px; }
				i { position: fixed; width: 10px; height: 10px; }
			`);
			const template = document.createElement("template");
			template.innerHTML = `<p></p><i id="early"></i><p></p><p></p>
				<section><i id="late"></i><i id="edge" style="top:0"></i></section><p></p><p></p>`;
			const flow = new Fragmenter(template.content, { width: 200, height: 120, type: "page", styles: [sheet] });
			const pages = [...flow].map((element) => {
				document.body.append(element);
				const origin = element.getBoundingClientRect();
				const at = (id) => {
					const rect = element.querySelector(`#${id}`).getBoundingClientRect();
					const top = rect.top - origin.top;
					return top < origin.height ? [rect.left - origin.left, top] : null;
				};
				const boxes = { early: at("early"), late: at("late"), edge: at("edge") };
				element.remove();
				return boxes;
			});
			flow.destroy();
			return pages;
		});
		const reached = { early: [0, 50], late: [40, 35], edge: [40, 0] };
		expect(result).toEqual([{ ...reached, late: null, edge: [0, 0] }, reached, reached]);
	});

	test("repeats a nested box with an inline position in other segments, also after a reflow", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("section + section { break-before: page; }");
			const template = document.createElement("template");
			template.innerHTML = `<section>one</section>
				<section style="padding-left: 40px"><i style="position: fixed">pin</i><p>two</p></section>
				<section>three</section>`;
			const flow = new Fragmenter(template.content, { width: 200, height: 120, type: "page", styles: [sheet] });
			const read = (pages) => pages.map((element) => {
				document.body.append(element);
				const left = element.querySelector("i").getBoundingClientRect().left - element.getBoundingClientRect().left;
				element.remove();
				return left;
			});
			const lefts = [read([...flow]), read([...flow.reflow(1)])];
			flow.destroy();
			return lefts;
		});
		expect(result).toEqual([[0, 40, 40], [40, 40]]);
	});

	test("repeats a box that an edit makes fixed before a reflow", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			return ["", "div + div { break-before: page; }"].map((css) => {
				const template = document.createElement("template");
				template.innerHTML = "<div><p>a</p></div><div><p>b</p><p>c</p></div>";
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(`p { height: 60px; margin: 0; } ${css}`);
				const flow = new Fragmenter(template.content, { width: 200, height: 70, type: "page", styles: [sheet] });
				const [, edited] = template.content.querySelectorAll("p");
				flow.flow();
				edited.style.position = "fixed";
				const pages = [...flow.reflow(0)].map((element) => element.textContent);
				flow.destroy();
				return pages;
			});
		});
		expect(result).toEqual(Array(2).fill(["ab", "cb"]));
	});

	test("repeats a box that only its shadow root makes fixed from the page it is reached on", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			customElements.define("fixed-host", class extends HTMLElement {
				constructor() {
					super();
					this.attachShadow({ mode: "open" }).innerHTML = "<style>:host { position: fixed; }</style><slot></slot>";
				}
			});
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("p { height: 60px; margin: 0; }");
			const template = document.createElement("template");
			template.innerHTML = "<p>a</p><p>b</p><fixed-host>x</fixed-host><p>c</p>";
			const flow = new Fragmenter(template.content, { width: 200, height: 70, type: "page", styles: [sheet] });
			const read = (pages) => pages.map((element) => element.textContent);
			const texts = [read([...flow]), read([...flow.reflow(0)])];
			flow.destroy();
			return texts;
		});
		expect(result).toEqual(Array(2).fill(["a", "bx", "cx"]));
	});

	test("does not draw a header taken out of the source before a reflow", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			return ["", "p + p { break-before: page; }"].map((css) => {
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(`p { height: 60px; margin: 0; } header { position: fixed; } ${css}`);
				const template = document.createElement("template");
				template.innerHTML = "<header>x</header><p>a</p><p>b</p>";
				const header = template.content.firstElementChild;
				const flow = new Fragmenter(template.content, { width: 200, height: 70, type: "page", styles: [sheet] });
				flow.flow();
				header.remove();
				const pages = [...flow.reflow(0)].map((element) => element.textContent);
				flow.destroy();
				return pages;
			});
		});
		expect(result).toEqual(Array(2).fill(["a", "b"]));
	});

	test("draws copies in source order, also of boxes in other segments", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("section + section { break-before: page; } body i { position: fixed; }");
			const template = document.createElement("template");
			template.innerHTML = "<section>1</section><section>2<p><i>a</i></p></section><section>3</section><i>b</i>";
			const flow = new Fragmenter(template.content, { width: 200, height: 120, type: "page", styles: [sheet] });
			const pages = [...flow].map((element) => element.textContent);
			flow.destroy();
			return pages;
		});
		expect(result).toEqual(["1ab", "2ab", "3ab"]);
	});

	test("repeats a box that a handler makes fixed in beforeMeasure(), not one it detaches", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			class Pin extends LayoutHandler {
				beforeMeasure({ root }) {
					root.querySelector("i").style.position = "fixed";
					root.querySelector("b")?.remove();
				}
			}
			const template = document.createElement("template");
			template.innerHTML = "<b style='position: fixed'>gone</b><p style='height: 200px'></p><i>pin</i>";
			const flow = new Fragmenter(template.content, { width: 200, height: 120, type: "page", handlers: [Pin] });
			const pages = [...flow].map((element) => element.textContent);
			flow.destroy();
			return pages;
		});
		expect(result).toEqual(["pin", "pin"]);
	});

	test("repeats a box that a handler adds on pages of another width", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			class Add extends LayoutHandler {
				beforeMeasure({ root }) {
					root.querySelector("p").insertAdjacentHTML("afterend", "<i style='position: fixed'>pin</i>");
				}
			}
			const styles = new CSSStyleSheet();
			styles.replaceSync("@page { size: 200px 100px; margin: 0; } @page :left { size: 300px 100px; } body, p { margin: 0; }");
			const template = document.createElement("template");
			template.innerHTML = "<div><p>a</p><p style='height: 200px'></p></div>";
			const flow = new Fragmenter(template.content, { styles: [styles], handlers: [Add] });
			const pages = [...flow].map((element) => element.textContent);
			flow.destroy();
			return pages;
		});
		expect(result).toEqual(["apin", "pin", "pin"]);
	});

	test("keeps other pages when a layout pass invalidates one", async ({ page }) => {
		const laidOut = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");
			const passes = [0];
			class Invalidate extends LayoutHandler {
				prepareContent() {
					this.context.registerLayoutPass(2);
				}
				beforeLayout() {
					passes[passes.length - 1]++;
				}
				afterLayoutPass({ pass, fragments }) {
					if (pass > 0) return null;
					passes.push(0);
					return { invalidate: [fragments[3].childFragments[0].node.element] };
				}
			}
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("body { margin: 0; } p { height: 60px; margin: 0; } i { position: fixed; }");
			const template = document.createElement("template");
			template.innerHTML = `<i>fixed</i>${"<p></p>".repeat(20)}`;
			const flow = new Fragmenter(template.content, {
				width: 200, height: 120, styles: [sheet], handlers: [Invalidate],
			});
			flow.flow();
			flow.destroy();
			return passes;
		});
		expect(laidOut).toEqual([10, 1]);
	});

	test("preserves non-zero authored insets relative to the fragmentainer", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { ConstraintSpace, FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");

			const template = document.createElement("template");
			template.innerHTML = `
				<div class="top-left" style="position: fixed; top: 20px; left: 30px; width: 100px; height: 40px; margin: 0;"></div>
				<div class="bottom-right" style="position: fixed; bottom: 15px; right: 25px; width: 80px; height: 30px; margin: 0;"></div>
				<div style="height: 300px; margin: 0;"></div>
			`;
			const layout = new Fragmenter(template.content, {
				constraintSpace: new ConstraintSpace({
					availableInlineSize: 400,
					availableBlockSize: 400,
					fragmentainerBlockSize: 400,
					blockFragmentationType: FRAGMENTATION_PAGE,
				}),
			});
			const [el] = [...layout.flow()];
			document.body.appendChild(el);
			const pageRect = el.getBoundingClientRect();
			const tl = el.querySelector(".top-left");
			const br = el.querySelector(".bottom-right");
			const tlRect = tl.getBoundingClientRect();
			const brRect = br.getBoundingClientRect();
			el.remove();
			layout.destroy();
			return {
				tlStyle: { top: tl.style.top, left: tl.style.left, insetBlockStart: tl.style.insetBlockStart },
				brStyle: { bottom: br.style.bottom, right: br.style.right, insetBlockEnd: br.style.insetBlockEnd },
				tlOffset: { top: Math.round(tlRect.top - pageRect.top), left: Math.round(tlRect.left - pageRect.left) },
				brOffset: { bottom: Math.round(pageRect.bottom - brRect.bottom), right: Math.round(pageRect.right - brRect.right) },
			};
		});
		expect(result).toEqual({
			tlStyle: { top: "20px", left: "30px", insetBlockStart: "" },
			brStyle: { bottom: "15px", right: "25px", insetBlockEnd: "" },
			tlOffset: { top: 20, left: 30 },
			brOffset: { bottom: 15, right: 25 },
		});
	});
});
