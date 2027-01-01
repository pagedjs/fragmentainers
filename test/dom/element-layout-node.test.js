import { test, expect } from "../browser-fixture.js";

test.describe("ElementLayoutNode", () => {
	test("edges sum border and padding along each logical axis", async ({ page }) => {
		const edges = await page.evaluate(async () => {
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
			const { FlowContext } = await import("/src/fragmentation/flow-context.js");
			const { flowAxes } = await import("/src/layout/flow-axes.js");
			const element = document.createElement("div");
			element.style.cssText = "writing-mode: vertical-rl; padding: 1px 2px 3px 4px; border: 2px solid";
			document.body.appendChild(element);
			const node = new ElementLayoutNode(element);
			node.context = new FlowContext();
			node.context.axes = flowAxes("vertical-rl");
			return node.edges;
		});
		expect(edges).toEqual({
			inlineStart: 3, inlineEnd: 5, inline: 8,
			blockStart: 4, blockEnd: 6, block: 10,
		});
	});

	test("snapshots all three counter directives", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
			const element = document.createElement("div");
			element.style.counterReset = "chapter 2";
			element.style.counterSet = "chapter 5";
			element.style.counterIncrement = "chapter 3";
			document.body.appendChild(element);
			const node = new ElementLayoutNode(element);
			const directives = {
				reset: node.counterReset,
				set: node.counterSet,
				increment: node.counterIncrement,
			};
			element.remove();
			return directives;
		});
		expect(result).toEqual({
			reset: "chapter 2",
			set: "chapter 5",
			increment: "chapter 3",
		});
	});

	test("resolves page names from the context's page rules", async ({ page }) => {
		const names = await page.evaluate(async () => {
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
			const { FlowContext } = await import("/src/fragmentation/flow-context.js");
			const { collectDeclarations } = await import("/src/styles/rule-cascade.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("body .cover { page: cover } p { page: text } .plain { page: auto }");
			document.body.innerHTML =
				"<section class='cover'><p></p><p class='plain'></p><p style='page: own'></p></section>";
			const root = new ElementLayoutNode(document.body.firstElementChild);
			root.context = new FlowContext();
			root.context.pageRules = collectDeclarations([sheet], ["page"]);
			return [root, ...root.children].map((node) => [node.page, node.usedPage]);
		});
		expect(names).toEqual([
			["cover", "cover"],
			["text", "text"],
			[null, "cover"],
			["own", "own"],
		]);
	});

	test.describe("debugName", () => {
		test("formats tag#id.class1.class2", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.id = "foo";
				div.className = "bar baz";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const debugName = node.debugName;
				container.remove();
				return { debugName };
			});
			expect(result.debugName).toBe("div#foo.bar.baz");
		});

		test("formats tag only when no id or class", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const p = document.createElement("p");
				container.appendChild(p);
				const node = new ElementLayoutNode(p);
				const debugName = node.debugName;
				container.remove();
				return { debugName };
			});
			expect(result.debugName).toBe("p");
		});
	});

	test.describe("classification", () => {
		test("overflow establishes a formatting context unless visible or clip", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const establishes = (overflow) => {
					const div = document.createElement("div");
					div.style.overflow = overflow;
					container.appendChild(div);
					return new ElementLayoutNode(div).establishesBlockFormattingContext;
				};
				const out = {
					visible: establishes("visible"),
					clip: establishes("clip"),
					clipOneAxis: establishes("visible clip"),
					hidden: establishes("hidden"),
					autoOneAxis: establishes("visible auto"),
				};
				container.remove();
				return out;
			});
			expect(result).toEqual({
				visible: false,
				clip: false,
				clipOneAxis: false,
				hidden: true,
				autoOneAxis: true,
			});
		});

		test("img is a replaced element", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const img = document.createElement("img");
				container.appendChild(img);
				const node = new ElementLayoutNode(img);
				const isReplacedElement = node.isReplacedElement;
				container.remove();
				return { isReplacedElement };
			});
			expect(result.isReplacedElement).toBe(true);
		});

		test("div is not a replaced element", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const isReplacedElement = node.isReplacedElement;
				container.remove();
				return { isReplacedElement };
			});
			expect(result.isReplacedElement).toBe(false);
		});

		test("overflow-y: scroll is scrollable", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.overflowY = "scroll";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const isScrollable = node.isScrollable;
				container.remove();
				return { isScrollable };
			});
			expect(result.isScrollable).toBe(true);
		});

		test("explicit height means hasExplicitBlockSize", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.height = "100px";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const hasExplicitBlockSize = node.hasExplicitBlockSize;
				container.remove();
				return { hasExplicitBlockSize };
			});
			expect(result.hasExplicitBlockSize).toBe(true);
		});

		test("auto height means no explicit block size", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const hasExplicitBlockSize = node.hasExplicitBlockSize;
				container.remove();
				return { hasExplicitBlockSize };
			});
			expect(result.hasExplicitBlockSize).toBe(false);
		});

		test("percentage height is not an explicit px length", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				container.style.height = "400px";
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.height = "50%";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const out = {
					hasExplicitBlockSize: node.hasExplicitBlockSize,
					computedBlockSize: node.computedBlockSize(),
				};
				container.remove();
				return out;
			});
			expect(result.hasExplicitBlockSize).toBe(false);
			expect(result.computedBlockSize).toBe(null);
		});

		test("percentage margin does not resolve to a bare pixel value", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				container.style.width = "400px";
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.marginBlockStart = "10%";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const margin = node.marginBlockStart;
				container.remove();
				return { margin };
			});
			expect(result.margin).toBe(0);
		});

		test("display: flex is a flex container", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.display = "flex";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const isFlexContainer = node.isFlexContainer;
				container.remove();
				return { isFlexContainer };
			});
			expect(result.isFlexContainer).toBe(true);
		});

		test("display: grid is a grid container", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.display = "grid";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const isGridContainer = node.isGridContainer;
				container.remove();
				return { isGridContainer };
			});
			expect(result.isGridContainer).toBe(true);
		});

		test("column-count: 3 is a multicol container", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.columnCount = "3";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const isMulticolContainer = node.isMulticolContainer;
				container.remove();
				return { isMulticolContainer };
			});
			expect(result.isMulticolContainer).toBe(true);
		});

		test("overflow: hidden sets hasOverflowHidden", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.overflow = "hidden";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const hasOverflowHidden = node.hasOverflowHidden;
				container.remove();
				return { hasOverflowHidden };
			});
			expect(result.hasOverflowHidden).toBe(true);
		});
	});

	test.describe("box model", () => {
		test("resolves percentage block padding against the containing width", async ({ page }) => {
			const padding = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				container.style.width = "400px";
				container.innerHTML = '<div style="width:200px;padding-block:60% 5%"></div>';
				document.body.appendChild(container);
				const node = new ElementLayoutNode(container.firstElementChild);
				const values = [node.paddingBlockStart, node.paddingBlockEnd];
				container.remove();
				return values;
			});
			expect(padding).toEqual([240, 20]);
		});

		test("returns margin, padding, and border block-start values", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.margin = "10px";
				div.style.padding = "20px";
				div.style.border = "5px solid black";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const marginBlockStart = node.marginBlockStart;
				const paddingBlockStart = node.paddingBlockStart;
				const borderBlockStart = node.borderBlockStart;
				container.remove();
				return { marginBlockStart, paddingBlockStart, borderBlockStart };
			});
			expect(result.marginBlockStart).toBe(10);
			expect(result.paddingBlockStart).toBe(20);
			expect(result.borderBlockStart).toBe(5);
		});

		test("returns margin, padding, and border block-end values", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.margin = "10px";
				div.style.padding = "20px";
				div.style.border = "5px solid black";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const marginBlockEnd = node.marginBlockEnd;
				const paddingBlockEnd = node.paddingBlockEnd;
				const borderBlockEnd = node.borderBlockEnd;
				container.remove();
				return { marginBlockEnd, paddingBlockEnd, borderBlockEnd };
			});
			expect(result.marginBlockEnd).toBe(10);
			expect(result.paddingBlockEnd).toBe(20);
			expect(result.borderBlockEnd).toBe(5);
		});
	});

	test.describe("children", () => {
		test("returns ElementLayoutNode children for block children", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const parent = document.createElement("div");
				parent.innerHTML = "<div>A</div><div>B</div>";
				container.appendChild(parent);
				const node = new ElementLayoutNode(parent);
				const childrenLength = node.children.length;
				const child0IsElementLayoutNode = node.children[0] instanceof ElementLayoutNode;
				const child1IsElementLayoutNode = node.children[1] instanceof ElementLayoutNode;
				container.remove();
				return { childrenLength, child0IsElementLayoutNode, child1IsElementLayoutNode };
			});
			expect(result.childrenLength).toBe(2);
			expect(result.child0IsElementLayoutNode).toBe(true);
			expect(result.child1IsElementLayoutNode).toBe(true);
		});

		test("skips display:none children", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const parent = document.createElement("div");
				parent.innerHTML = '<div>A</div><div style="display:none">B</div>';
				container.appendChild(parent);
				const node = new ElementLayoutNode(parent);
				const childrenLength = node.children.length;
				container.remove();
				return { childrenLength };
			});
			expect(result.childrenLength).toBe(1);
		});

		test("skips script tags", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const parent = document.createElement("div");
				parent.innerHTML = "<div>A</div><script>var x=1;</script>";
				container.appendChild(parent);
				const node = new ElementLayoutNode(parent);
				const childrenLength = node.children.length;
				container.remove();
				return { childrenLength };
			});
			expect(result.childrenLength).toBe(1);
		});

		test("skips style tags", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const parent = document.createElement("div");
				parent.innerHTML = "<div>A</div><style>.x{}</style>";
				container.appendChild(parent);
				const node = new ElementLayoutNode(parent);
				const childrenLength = node.children.length;
				container.remove();
				return { childrenLength };
			});
			expect(result.childrenLength).toBe(1);
		});

		test("wraps mixed inline/block content with AnonymousBlockBox", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const { AnonymousBlockBox } = await import("/src/layout/anonymous-block-box.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const parent = document.createElement("div");
				parent.innerHTML = "Some text <div>block</div> more text";
				container.appendChild(parent);
				const node = new ElementLayoutNode(parent);
				const childrenLength = node.children.length;
				const child0IsAnonymousBlockBox = node.children[0] instanceof AnonymousBlockBox;
				const child1IsElementLayoutNode = node.children[1] instanceof ElementLayoutNode;
				const child2IsAnonymousBlockBox = node.children[2] instanceof AnonymousBlockBox;
				container.remove();
				return {
					childrenLength,
					child0IsAnonymousBlockBox,
					child1IsElementLayoutNode,
					child2IsAnonymousBlockBox,
				};
			});
			expect(result.childrenLength).toBe(3);
			expect(result.child0IsAnonymousBlockBox).toBe(true);
			expect(result.child1IsElementLayoutNode).toBe(true);
			expect(result.child2IsAnonymousBlockBox).toBe(true);
		});

		test("keeps a non-breaking space between blocks, drops collapsible white space", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const { AnonymousBlockBox } = await import("/src/layout/anonymous-block-box.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const kinds = (html) => {
					const parent = document.createElement("div");
					parent.innerHTML = html;
					container.appendChild(parent);
					return new ElementLayoutNode(parent).children.map((child) =>
						child instanceof AnonymousBlockBox ? "anon" : "block",
					);
				};
				const out = {
					nbsp: kinds("<p>a</p>\u00A0<p>b</p>"),
					emSpace: kinds("<p>a</p>\u2003<p>b</p>"),
					collapsible: kinds("<p>a</p> \t\n<p>b</p>"),
				};
				container.remove();
				return out;
			});
			expect(result.nbsp).toEqual(["block", "anon", "block"]);
			expect(result.emSpace).toEqual(["block", "anon", "block"]);
			expect(result.collapsible).toEqual(["block", "block"]);
		});

		// LAY-6a: a flow-root child is block-level, so adjacent text must be
		// wrapped in an AnonymousBlockBox instead of silently dropped.
		test("wraps inline text adjacent to a flow-root sibling (does not drop text)", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const { AnonymousBlockBox } = await import("/src/layout/anonymous-block-box.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const parent = document.createElement("div");
				parent.innerHTML = 'Some text <div style="display:flow-root">FR</div>';
				container.appendChild(parent);
				const node = new ElementLayoutNode(parent);
				const children = node.children;
				const out = {
					count: children.length,
					hasAnon: children.some((c) => c instanceof AnonymousBlockBox),
					lastIsDom: children[children.length - 1] instanceof ElementLayoutNode,
				};
				container.remove();
				return out;
			});
			expect(result.hasAnon).toBe(true);
			expect(result.count).toBe(2);
			expect(result.lastIsDom).toBe(true);
		});

		test("classifies two flow-root siblings as pure block children", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const parent = document.createElement("div");
				parent.innerHTML = '<div style="display:flow-root">A</div><div style="display:flow-root">B</div>';
				container.appendChild(parent);
				const node = new ElementLayoutNode(parent);
				const count = node.children.length;
				container.remove();
				return { count };
			});
			expect(result.count).toBe(2);
		});

		// LAY-6b: display:contents removes the box; its children join the parent.
		test("unwraps display:contents and promotes its block children", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const parent = document.createElement("div");
				parent.innerHTML = '<span style="display:contents"><div>A</div><div>B</div></span>';
				container.appendChild(parent);
				const node = new ElementLayoutNode(parent);
				const out = { count: node.children.length, names: node.children.map((c) => c.debugName) };
				container.remove();
				return out;
			});
			expect(result.count).toBe(2);
			expect(result.names).toEqual(["div", "div"]);
		});

		// Regression: an inline-level element that is NOT an inline formatting
		// context (e.g. display:ruby) sitting in a no-significant-text parent must
		// still be enumerated, not dropped by the pure-block branch.
		test("keeps a non-IFC inline-level child (display:ruby) in a pure-block parent", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const parent = document.createElement("div");
				parent.innerHTML = '<span style="display:ruby">x</span>';
				container.appendChild(parent);
				const node = new ElementLayoutNode(parent);
				const count = node.children.length;
				container.remove();
				return { count };
			});
			expect(result.count).toBe(1);
		});

		test("does not drop inline text inside a display:contents box", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const parent = document.createElement("div");
				parent.innerHTML = '<span style="display:contents">hi there</span>';
				container.appendChild(parent);
				const node = new ElementLayoutNode(parent);
				const out = {
					ifc: node.isInlineFormattingContext,
					text: node.children[0]?.inlineItemsData?.textContent.trim() ?? null,
				};
				container.remove();
				return out;
			});
			expect(result.ifc).toBe(true);
			expect(result.text).toBe("hi there");
		});
	});

	test.describe("blockSize", () => {
		test("returns the height of an element", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.height = "200px";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const blockSize = node.blockSize;
				container.remove();
				return { blockSize };
			});
			expect(result.blockSize).toBe(200);
		});
	});

	test.describe("display", () => {
		test("falls back to block for a disconnected element without throwing", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				// Never appended to the document — styles are unresolvable, so the
				// snapshot is skipped and display reports its documented default.
				const table = document.createElement("table");
				table.style.display = "table";
				const node = new ElementLayoutNode(table);
				return { connected: table.isConnected, display: node.display };
			});
			expect(result.connected).toBe(false);
			expect(result.display).toBe("block");
		});
	});

	test.describe("isInlineFormattingContext", () => {
		test("is true for a paragraph with text", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const p = document.createElement("p");
				p.textContent = "Hello world";
				container.appendChild(p);
				const node = new ElementLayoutNode(p);
				const isInlineFormattingContext = node.isInlineFormattingContext;
				container.remove();
				return { isInlineFormattingContext };
			});
			expect(result.isInlineFormattingContext).toBe(true);
		});

		test("is false for a div with block children", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.innerHTML = "<div>block</div>";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const isInlineFormattingContext = node.isInlineFormattingContext;
				container.remove();
				return { isInlineFormattingContext };
			});
			expect(result.isInlineFormattingContext).toBe(false);
		});

		test("is false for a replaced element", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const img = document.createElement("img");
				container.appendChild(img);
				const node = new ElementLayoutNode(img);
				const isInlineFormattingContext = node.isInlineFormattingContext;
				container.remove();
				return { isInlineFormattingContext };
			});
			expect(result.isInlineFormattingContext).toBe(false);
		});
	});

	test.describe("inlineItemsData", () => {
		test("collects items with correct types for mixed inline content", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const { INLINE_TEXT, INLINE_OPEN_TAG, INLINE_CLOSE_TAG } =
					await import("/src/measurement/collect-inlines.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const p = document.createElement("p");
				p.innerHTML = "Hello <em>world</em>";
				container.appendChild(p);
				const node = new ElementLayoutNode(p);
				const data = node.children[0].inlineItemsData;
				const isNotNull = data !== null;
				const textContent = data ? data.textContent : null;
				const types = data ? data.items.map((item) => item.type) : [];
				const hasInlineText = types.includes(INLINE_TEXT);
				const hasInlineOpenTag = types.includes(INLINE_OPEN_TAG);
				const hasInlineCloseTag = types.includes(INLINE_CLOSE_TAG);
				container.remove();
				return { isNotNull, textContent, hasInlineText, hasInlineOpenTag, hasInlineCloseTag };
			});
			expect(result.isNotNull).toBe(true);
			expect(result.textContent).toBe("Hello world");
			expect(result.hasInlineText).toBe(true);
			expect(result.hasInlineOpenTag).toBe(true);
			expect(result.hasInlineCloseTag).toBe(true);
		});

		test("returns null for non-IFC elements", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.innerHTML = "<div>block</div>";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const isNull = node.children.every((c) => !c.isInlineNode);
				container.remove();
				return { isNull };
			});
			expect(result.isNull).toBe(true);
		});
	});

	test.describe("fragmentation properties", () => {
		test("reads break-before", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.breakBefore = "page";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const breakBefore = node.breakBefore;
				container.remove();
				return { breakBefore };
			});
			expect(result.breakBefore).toBe("page");
		});

		test("reads break-after", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.breakAfter = "column";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const breakAfter = node.breakAfter;
				container.remove();
				return { breakAfter };
			});
			expect(result.breakAfter).toBe("column");
		});

		test("reads break-inside", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.breakInside = "avoid";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const breakInside = node.breakInside;
				container.remove();
				return { breakInside };
			});
			expect(result.breakInside).toBe("avoid");
		});

		test("reads orphans", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.orphans = "3";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const orphans = node.orphans;
				container.remove();
				return { orphans };
			});
			expect(result.orphans).toBe(3);
		});

		test("reads widows", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				div.style.widows = "4";
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const widows = node.widows;
				container.remove();
				return { widows };
			});
			expect(result.widows).toBe(4);
		});

		test("defaults orphans to 2", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const orphans = node.orphans;
				container.remove();
				return { orphans };
			});
			expect(result.orphans).toBe(2);
		});

		test("defaults breakBefore to auto", async ({ page }) => {
			const result = await page.evaluate(async () => {
				const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
				const container = document.createElement("div");
				document.body.appendChild(container);
				const div = document.createElement("div");
				container.appendChild(div);
				const node = new ElementLayoutNode(div);
				const breakBefore = node.breakBefore;
				container.remove();
				return { breakBefore };
			});
			expect(result.breakBefore).toBe("auto");
		});
	});
});

test.describe("AnonymousBlockBox", () => {
	test("has debugName [anon]", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { AnonymousBlockBox } = await import("/src/layout/anonymous-block-box.js");
			const container = document.createElement("div");
			document.body.appendChild(container);
			const parent = document.createElement("div");
			const text = document.createTextNode("hello");
			parent.appendChild(text);
			container.appendChild(parent);
			const anon = new AnonymousBlockBox(parent, [text]);
			const debugName = anon.debugName;
			container.remove();
			return { debugName };
		});
		expect(result.debugName).toBe("[anon]");
	});

	test("is an inline formatting context", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { AnonymousBlockBox } = await import("/src/layout/anonymous-block-box.js");
			const container = document.createElement("div");
			document.body.appendChild(container);
			const parent = document.createElement("div");
			const text = document.createTextNode("hello");
			parent.appendChild(text);
			container.appendChild(parent);
			const anon = new AnonymousBlockBox(parent, [text]);
			const isInlineFormattingContext = anon.isInlineFormattingContext;
			container.remove();
			return { isInlineFormattingContext };
		});
		expect(result.isInlineFormattingContext).toBe(true);
	});

	test("has neutral box model values", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { AnonymousBlockBox } = await import("/src/layout/anonymous-block-box.js");
			const anon = new AnonymousBlockBox(document.createElement("div"), []);
			return {
				marginBlockStart: anon.marginBlockStart,
				marginBlockEnd: anon.marginBlockEnd,
				paddingBlockStart: anon.paddingBlockStart,
				paddingBlockEnd: anon.paddingBlockEnd,
				borderBlockStart: anon.borderBlockStart,
				borderBlockEnd: anon.borderBlockEnd,
			};
		});
		expect(result.marginBlockStart).toBe(0);
		expect(result.marginBlockEnd).toBe(0);
		expect(result.paddingBlockStart).toBe(0);
		expect(result.paddingBlockEnd).toBe(0);
		expect(result.borderBlockStart).toBe(0);
		expect(result.borderBlockEnd).toBe(0);
	});

	test("has no element", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { AnonymousBlockBox } = await import("/src/layout/anonymous-block-box.js");
			const anon = new AnonymousBlockBox(document.createElement("div"), []);
			return { elementIsNull: anon.element === null };
		});
		expect(result.elementIsNull).toBe(true);
	});

	test("collects inlineItemsData from child nodes", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { AnonymousBlockBox } = await import("/src/layout/anonymous-block-box.js");
			const container = document.createElement("div");
			document.body.appendChild(container);
			const parent = document.createElement("div");
			const text = document.createTextNode("hello");
			parent.appendChild(text);
			container.appendChild(parent);
			const anon = new AnonymousBlockBox(parent, [text]);
			const data = anon.inlineItemsData;
			const isNotNull = data !== null;
			const textContent = data ? data.textContent : null;
			container.remove();
			return { isNotNull, textContent };
		});
		expect(result.isNotNull).toBe(true);
		expect(result.textContent).toBe("hello");
	});
});

test.describe("box record", () => {
	test("reads a box once per layout epoch", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");
			const { FlowContext } = await import("/src/fragmentation/flow-context.js");
			const verifyBoxes = FlowContext.verifyBoxes;
			FlowContext.verifyBoxes = false;
			const counts = { rect: 0, lines: 0 };
			const rect = Element.prototype.getBoundingClientRect;
			const lines = window.Range.prototype.getClientRects;
			Element.prototype.getBoundingClientRect = function () {
				counts.rect++;
				return rect.call(this);
			};
			window.Range.prototype.getClientRects = function () {
				counts.lines++;
				return lines.call(this);
			};
			const container = document.createElement("div");
			container.style.width = "100px";
			container.innerHTML = "text that wraps over several lines<div style='height:20px'></div>";
			document.body.appendChild(container);
			try {
				const node = new ElementLayoutNode(container);
				const context = new FlowContext();
				node.context = context;
				const anon = node.children[0];

				void node.blockSize;
				anon.measureLines();
				const once = { ...counts };
				void node.blockSize;
				anon.measureLines();
				const repeated = { ...counts };
				context.layoutEpoch++;
				void node.blockSize;
				anon.measureLines();
				return { once, repeated, bumped: { ...counts } };
			} finally {
				Element.prototype.getBoundingClientRect = rect;
				window.Range.prototype.getClientRects = lines;
				FlowContext.verifyBoxes = verifyBoxes;
				container.remove();
			}
		});
		expect(result.once.rect).toBe(1);
		expect(result.once.lines).toBeGreaterThan(0);
		expect(result.repeated).toEqual(result.once);
		expect(result.bumped).toEqual({ rect: 2, lines: result.once.lines * 2 });
	});
});
