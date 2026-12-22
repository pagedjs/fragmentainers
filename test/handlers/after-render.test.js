import { test, expect } from "../browser-fixture.js";

test.describe("LayoutHandler.afterRender", () => {
	test("runs in handler order after normal fragment composition is complete", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { FragmentationContext, Fragment } = await import("/src/fragmentation.js");
			const { HandlerRegistry, LayoutHandler } = await import("/src/handlers.js");

			const calls = [];
			let expectedFragment;
			class FirstHandler extends LayoutHandler {
				afterRender({ element, fragment }) {
					calls.push({
						name: "first",
						fragmentMatches: fragment === expectedFragment,
						fragmentIndex: element.fragmentIndex,
						namedPage: element.namedPage,
						hasFirst: element.hasAttribute("data-first"),
						hasLast: element.hasAttribute("data-last"),
							composeVisible: element.hasAttribute("data-compose"),
							contentVisible: element.querySelector("span")?.textContent,
							inlineSize: element.style.inlineSize,
							blockSize: element.style.blockSize,
							constraintBlockSize: element.constraints.contentArea.blockSize,
					});
					element.setAttribute("data-first-handler", "");
				}
			}
			class SecondHandler extends LayoutHandler {
				afterRender({ element, fragment }) {
					calls.push({
						name: "second",
						fragmentMatches: fragment === expectedFragment,
						firstHandlerVisible: element.hasAttribute("data-first-handler"),
					});
				}
			}

			class ComposeHandler extends LayoutHandler {
				renderFragment({ element }) {
					const child = document.createElement("span");
					child.textContent = "composed";
					element.appendChild(child);
					element.setAttribute("data-compose", "");
				}
			}

			const handlers = new HandlerRegistry([ComposeHandler, FirstHandler, SecondHandler]);
			handlers.init();
			const fragment = new Fragment(null, 0);
			expectedFragment = fragment;
			fragment.constraints = {
				contentArea: { inlineSize: 320, blockSize: 480 },
				namedPage: "chapter",
			};
			fragment.isFirst = true;
			fragment.isLast = true;

			const contextResult = new FragmentationContext([fragment], { sheets: [] }, { handlers });

			const context = Array.from(contextResult);
			return { calls, contextLength: context.length };
		});

		expect(result.contextLength).toBe(1);
		expect(result.calls).toEqual([
			{
				name: "first",
				fragmentMatches: true,
				fragmentIndex: 0,
				namedPage: "chapter",
				hasFirst: true,
				hasLast: true,
				composeVisible: true,
				contentVisible: "composed",
				inlineSize: "320px",
				blockSize: "480px",
				constraintBlockSize: 480,
			},
			{
				name: "second",
				fragmentMatches: true,
				firstHandlerVisible: true,
			},
		]);
	});

	test("runs exactly once for a blank fragmentainer after blank state is installed", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { FragmentationContext, Fragment } = await import("/src/fragmentation.js");
			const { HandlerRegistry, LayoutHandler } = await import("/src/handlers.js");

			const calls = [];
			class BlankHandler extends LayoutHandler {
				afterRender({ element, fragment }) {
					calls.push({
							isBlankFragment: fragment.isBlank,
							hasBlankAttribute: element.hasAttribute("data-blank-page"),
							inlineSize: element.style.inlineSize,
							blockSize: element.style.blockSize,
							constraintBlockSize: element.constraints.contentArea.blockSize,
						childCount: element.childNodes.length,
					});
				}
			}

			const handlers = new HandlerRegistry([BlankHandler]);
			handlers.init();
			const fragment = new Fragment(null, 0);
			fragment.constraints = {
				contentArea: { inlineSize: 320, blockSize: 480 },
				namedPage: null,
			};
			fragment.isBlank = true;

			const contextResult = new FragmentationContext([fragment], { sheets: [] }, { handlers });

			const context = Array.from(contextResult);
			return { calls, contextLength: context.length };
		});

		expect(result.contextLength).toBe(1);
		expect(result.calls).toEqual([
			{
				isBlankFragment: true,
				hasBlankAttribute: true,
				inlineSize: "320px",
				blockSize: "480px",
				constraintBlockSize: 480,
				childCount: 0,
			},
		]);
	});

	test("uses the flow's handler instances for normal and blank pages", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");
			const { PageResolver } = await import("/src/resolvers/page-resolver.js");

			const calls = [];
			class ComposeProbe extends LayoutHandler {
				afterRender({ element, fragment }) {
					calls.push({
						blank: fragment.isBlank,
						blankAttribute: element.hasAttribute("data-blank-page"),
						fragmentIndex: element.fragmentIndex,
					});
				}
			}

			const originalHandlers = Fragmenter.handlers;
			Fragmenter.handlers = [...originalHandlers, ComposeProbe];
			let layout;
			try {
				const template = document.createElement("template");
				template.innerHTML = `<div style="height:50px;margin:0"></div>
					<div style="height:50px;margin:0;break-before:right"></div>`;
				layout = new Fragmenter(template.content, {
					resolver: new PageResolver([], { width: 300, height: 100 }),
				});
				const contextResult = layout.flow();
				const context = Array.from(contextResult);
				return { calls, pageCount: context.length };
			} finally {
				layout?.destroy();
				Fragmenter.handlers = originalHandlers;
			}
		});

		expect(result.pageCount).toBe(3);
		expect(result.calls).toEqual([
			{ blank: false, blankAttribute: false, fragmentIndex: 0 },
			{ blank: true, blankAttribute: true, fragmentIndex: 1 },
			{ blank: false, blankAttribute: false, fragmentIndex: 2 },
		]);
	});
});

test("fragmentConnected() runs once, when the element enters the document", async ({ page }) => {
	const sizes = await page.evaluate(async () => {
		const { Fragmenter, LayoutHandler } = await import("/src/index.js");
		const calls = [];
		class Mounted extends LayoutHandler {
			fragmentConnected({ element, fragment }) {
				calls.push([fragment.blockSize, element.getBoundingClientRect().height]);
			}
		}
		const template = document.createElement("template");
		template.innerHTML = "<div style=\"height: 50px\"></div>";
		const flow = new Fragmenter(template.content, { width: 200, height: 100, handlers: [Mounted] });
		const [element] = flow;
		const before = calls.length;
		document.body.append(element);
		document.body.append(element);
		element.remove();
		flow.destroy();
		return { before, calls };
	});

	expect(sizes).toEqual({ before: 0, calls: [[50, 100]] });
});
