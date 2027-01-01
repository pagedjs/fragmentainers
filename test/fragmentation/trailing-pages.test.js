import { test, expect } from "../browser-fixture.js";

/**
 * Lay out a page-based flow beside a parallel flow of 100px bodies, one per
 * page, and describe each page as "blank" or its main text followed by its
 * parallel text.
 *
 * @param {import("@playwright/test").Page} page
 * @param {{ html: string, bodies: string[], reflowFrom?: number }} options -
 *   `reflowFrom` re-lays the flow from that page index.
 * @returns {Promise<{ pages: string[], reflowed: string[]|null }>}
 */
async function layOut(page, options) {
	return page.evaluate(async ({ html, bodies, reflowFrom }) => {
		const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
		const { ParallelFlow } = await import("/src/fragmentation/parallel-flow.js");
		const { LayoutHandler } = await import("/src/handlers/handler.js");
		const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

		class ParallelBodies extends LayoutHandler {
			#flow;
			#host;

			init() {
				this.#flow = new ParallelFlow(this.context, {
					getMaxBlockSize: () => 100,
					compose({ element, fragment, breakToken }) {
						const area = document.createElement("aside");
						area.appendChild(fragment.build(breakToken));
						element.appendChild(area);
					},
				});
				this.#host = document.createElement("div");
				this.#host.style.cssText = "position:absolute;left:-9999px;width:300px";
				this.#host.innerHTML = bodies
					.map((text) => `<div style="height:100px;margin:0">${text}</div>`)
					.join("");
				document.body.appendChild(this.#host);
				this.#flow.enqueue(
					Array.from(this.#host.children, (element) => {
						const node = new ElementLayoutNode(element);
						node.context = this.context;
						return node;
					}),
				);
			}

			getFlow() {
				return this.#flow;
			}

			destroy() {
				this.#flow?.destroy();
				this.#host?.remove();
			}
		}

		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			@page { size: 300px 400px; margin: 0; }
			body { margin: 0; }
			p { height: 50px; margin: 0; }
		`);
		const template = document.createElement("template");
		template.innerHTML = html;

		const describe = (elements, fragments) =>
			[...elements].map((element, i) => {
				if (fragments[i].isBlank) return "blank";
				const main = [...element.querySelectorAll("p")].map((p) => p.textContent);
				const parallel = element.querySelector("aside")?.textContent;
				return [...main, parallel].filter(Boolean).join(" ");
			});

		let flow;
		try {
			flow = new Fragmenter(template.content, { styles: [sheet], handlers: [ParallelBodies] });
			const pages = describe(flow.flow(), flow.fragments);
			let reflowed = null;
			if (reflowFrom !== undefined) {
				const context = flow.reflow(reflowFrom);
				reflowed = describe(context, flow.fragments.slice(reflowFrom));
			}
			return { pages, reflowed };
		} finally {
			flow?.destroy();
		}
	}, options);
}

// Page 0 is a right page, so odd indices are left pages.
test.describe("pages that only drain a parallel flow", () => {
	test("follow a last segment starting with a side break without blanks", async ({ page }) => {
		const { pages, reflowed } = await layOut(page, {
			html: "<p>A</p><p style=\"break-before:right\">B</p>",
			bodies: ["1", "2", "3", "4", "5"],
			reflowFrom: 3,
		});
		expect(pages).toEqual(["A 1", "blank", "B 2", "3", "4", "5"]);
		expect(reflowed).toEqual(["3", "4", "5"]);
	});

	test("keep the blanks that side breaks in the main flow require", async ({ page }) => {
		const { pages } = await layOut(page, {
			html: "<p style=\"break-before:left\">A</p><p style=\"break-before:left\">B</p>",
			bodies: ["1", "2", "3", "4"],
		});
		expect(pages).toEqual(["blank", "A 1", "blank", "B 2", "3", "4"]);
	});
});
