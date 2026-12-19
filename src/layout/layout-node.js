import {
	measureElementBlockSize,
	measureElementInlineSize,
	measureCellContentBlockSize,
} from "../measurement/block-size.js";
import { resolveLineHeight } from "../measurement/line-box.js";
import { computedStyleMap, HAS_TYPED_OM } from "../styles/computed-style-map.js";
import { hasNonCollapsibleText, typedLengthToPx } from "../styles/css-values.js";
import { buildCumulativeHeights, isReplacedElement } from "./layout-helpers.js";
import { AnonymousBlockNode } from "./anonymous-block-node.js";
import { LayoutNode } from "./layout-node-base.js";
import { collectThroughMarginEnd } from "./margin-collapsing.js";

// Box decoration break (node.boxDecorationBreak)
export const BOX_DECORATION_SLICE = "slice";
export const BOX_DECORATION_CLONE = "clone";

const INLINE_DISPLAYS = new Set([
	"inline",
	"inline-block",
	"inline-table",
	"inline-flex",
	"inline-grid",
	"math",
	"inline math",
]);

function cssPx(value) {
	return typedLengthToPx(value) ?? 0;
}

function paddingPx(element, map, property) {
	// Typed OM preserves percentages. The resolved style uses the containing block's inline size.
	const px = typedLengthToPx(map.get(property));
	if (px !== null) return px;
	const resolved = getComputedStyle(element).getPropertyValue(property);
	return resolved.endsWith("px") ? parseFloat(resolved) : 0;
}

function cssKeyword(value, fallback) {
	if (!value) return fallback;
	return typeof value.value === "string" ? value.value : value.toString();
}

// Chrome's CSS TypedOM resolves `border-*-width` even when `border-style` is `none`.
function cssBorderWidth(map, edge) {
	const style = cssKeyword(map.get(`border-${edge}-style`), "none");
	if (style === "none" || style === "hidden") return 0;
	return cssPx(map.get(`border-${edge}-width`));
}

/**
 * Read-only LayoutNode wrapper that resolves and caches a DOM element's
 * computed styles on demand.
 *
 * @returns {DOMLayoutNode} DOM-backed layout node
 */
export class DOMLayoutNode extends LayoutNode {
	#element;
	#styleMap = null;
	#disconnectedStyleMap = null;
	/** @type {Map<string, CSSStyleValue|null>|null} */
	#styleValues = null;
	#styleValuesEpoch = -1;
	/** @type {LayoutNode[]|null} */
	#children = null;
	/** @type {{ nodes: Node[], displays: Array<string|null> }|null} */
	#flowChildNodes = null;
	#flowChildNodesEpoch = -1;
	#isInlineFormattingContext = null;
	#intrinsicBlockSizeCache = null;
	#cumulativeHeights = null;
	#display = null;
	#textAlign = null;
	#textAlignLast = null;
	#whiteSpace = null;
	#boxDecorationBreak = null;
	#boxSizing = null;
	#marginBlockStart = null;
	#marginBlockEnd = null;
	#paddingBlockStart = null;
	#paddingBlockEnd = null;
	#borderBlockStart = null;
	#borderBlockEnd = null;
	/** @type {number|undefined} */
	#borderSpacingBlock = undefined;
	#breakBeforeOverride = null;
	#breakInsideOverride = null;
	#pageOverride = undefined;

	/**
	 * @param {Element} element - Element represented by the layout node
	 */
	constructor(element) {
		super();
		this.#element = element;
	}

	get element() {
		return this.#element;
	}

	get debugName() {
		const tag = this.element.tagName?.toLowerCase() || "unknown";
		const id = this.element.id ? `#${this.element.id}` : "";
		const cls = this.element.className
			? `.${String(this.element.className).split(/\s+/).join(".")}`
			: "";
		return `${tag}${id}${cls}`;
	}

	#getStyleMap() {
		if (this.#styleMap) return this.#styleMap;
		// Snapshot only while connected: computed styles are unresolved
		// off-document. A disconnected read returns a live (default-valued) map
		// without caching, so a later connected read still takes the real
		// snapshot and the cached scalars (#display, margins, …) stay null →
		// their getters report documented defaults rather than stale values.
		if (!this.element.isConnected) {
			// Cache the fallback so repeated disconnected reads don't re-allocate a
			// computed-style map; it is dropped on the first connected read below.
			if (!this.#disconnectedStyleMap) {
				this.#disconnectedStyleMap = computedStyleMap(this.element);
			}
			return this.#disconnectedStyleMap;
		}
		this.#disconnectedStyleMap = null;
		this.#styleMap = computedStyleMap(this.element);
		const map = this.#styleMap;
		this.#display = cssKeyword(map.get("display"), "block");
		this.#textAlign = cssKeyword(map.get("text-align"), "start");
		this.#textAlignLast = cssKeyword(map.get("text-align-last"), "auto");
		this.#whiteSpace = cssKeyword(map.get("white-space"), "normal");
		this.#boxDecorationBreak = cssKeyword(
			map.get("box-decoration-break"),
			BOX_DECORATION_SLICE,
		);
		this.#boxSizing = cssKeyword(map.get("box-sizing"), "content-box");
		this.#marginBlockStart = cssPx(map.get("margin-block-start"));
		this.#marginBlockEnd = cssPx(map.get("margin-block-end"));
		this.#paddingBlockStart = paddingPx(this.element, map, "padding-block-start");
		this.#paddingBlockEnd = paddingPx(this.element, map, "padding-block-end");
		this.#borderBlockStart = cssBorderWidth(map, "block-start");
		this.#borderBlockEnd = cssBorderWidth(map, "block-end");
		return this.#styleMap;
	}

	/**
	 * Cache computed values for the current style epoch. Disconnected elements
	 * report defaults, and nodes without a flow have no epoch to invalidate
	 * the cache.
	 *
	 * @param {string} property
	 * @returns {CSSStyleValue|null|undefined}
	 */
	#style(property) {
		const map = this.#getStyleMap();
		if (!this.hasContext || !this.element.isConnected) return map.get(property);
		const epoch = this.context.styleEpoch;
		if (this.#styleValuesEpoch !== epoch) {
			this.#styleValues = new Map();
			this.#styleValuesEpoch = epoch;
		}
		let value = this.#styleValues.get(property);
		if (value === undefined) {
			value = map.get(property) ?? null;
			this.#styleValues.set(property, value);
		}
		return value;
	}

	getCustomProperty(name) {
		const v = this.#style(`--${name}`);
		if (!v) return null;
		const s = typeof v.value === "string" ? v.value : v.toString();
		return s.trim() || null;
	}

	get position() {
		return cssKeyword(this.#style("position"), "static");
	}

	get isFloating() {
		const f = cssKeyword(this.#style("float"), "none");
		return f === "left" || f === "right" || f === "inline-start" || f === "inline-end";
	}

	/**
	 * CSS2 §8.3.1 / §4.2: does this box establish a new block formatting
	 * context? BFC roots do not margin-collapse with their in-flow children,
	 * so the through-collapse walkers must stop at them.
	 */
	get establishesBlockFormattingContext() {
		const d = this.display;
		if (
			d === "flex" || d === "inline-flex" ||
			d === "grid" || d === "inline-grid" ||
			d === "flow-root" ||
			d === "table" || d === "inline-table" ||
			d === "table-cell" || d === "table-caption" ||
			INLINE_DISPLAYS.has(d)
		) {
			return true;
		}
		if (this.isFloating) return true;
		const pos = this.position;
		if (pos === "absolute" || pos === "fixed") return true;
		// CSS Overflow 3 §3.1: `clip` on either axis establishes no formatting
		// context, and `visible` beside a scrolling axis computes to `auto`.
		const notFlow = (v) => v !== "visible" && v !== "clip";
		if (
			notFlow(cssKeyword(this.#style("overflow-y"), "visible")) ||
			notFlow(cssKeyword(this.#style("overflow-x"), "visible"))
		) {
			return true;
		}
		const contain = cssKeyword(this.#style("contain"), "none");
		if (contain === "none") return false;
		if (/\b(layout|content|strict|paint)\b/.test(contain)) return true;
		return false;
	}

	// A non-zero used min-block-size blocks last-child margin collapse
	// (CSS2 §8.3.1 §3.3). Percent/auto resolve to null here → treated as 0.
	get hasMinBlockSize() {
		const v = typedLengthToPx(this.#style("min-height"));
		return v != null && v > 0;
	}

	get isMathRoot() {
		return this.element.namespaceURI === "http://www.w3.org/1998/Math/MathML" &&
			this.element.localName === "math";
	}

	get isReplacedElement() {
		return isReplacedElement(this.element);
	}

	get isScrollable() {
		const oy = cssKeyword(this.#style("overflow-y"), "visible");
		const ox = cssKeyword(this.#style("overflow-x"), "visible");
		return oy === "scroll" || oy === "auto" || ox === "scroll" || ox === "auto";
	}

	get hasOverflowHidden() {
		if (cssKeyword(this.#style("overflow-y"), "visible") === "hidden") return true;
		if (cssKeyword(this.#style("overflow-block"), "visible") === "hidden") return true;
		return false;
	}

	get hasExplicitBlockSize() {
		if (!HAS_TYPED_OM) return false;
		// A resolvable px length is an explicit height; percent (auto-behaving)
		// and `auto` are not.
		return typedLengthToPx(this.#style("height")) != null;
	}

	get display() {
		if (this.#display === null) this.#getStyleMap();
		return this.#display ?? "block";
	}

	get isTable() {
		const d = this.display;
		return d === "table" || d === "inline-table";
	}

	get isTableRow() {
		return this.display === "table-row";
	}

	get isTableHeaderGroup() {
		return this.display === "table-header-group";
	}

	get isTableSection() {
		const d = this.display;
		return d === "table-row-group" || d === "table-header-group" || d === "table-footer-group";
	}

	get isTableCell() {
		return this.display === "table-cell";
	}

	/**
	 * Vertical border-spacing for tables using the separated borders model.
	 * Returns the table's vertical spacing value for table and table-section
	 * nodes; 0 for everything else and for border-collapse: collapse tables.
	 */
	get borderSpacingBlock() {
		if (this.#borderSpacingBlock !== undefined) return this.#borderSpacingBlock;
		const el = this.isTable
			? this.element
			: this.isTableSection
				? this.element.closest("table")
				: null;
		if (!el) {
			this.#borderSpacingBlock = 0;
			return 0;
		}
		const style = getComputedStyle(el);
		if (style.borderCollapse === "collapse") {
			this.#borderSpacingBlock = 0;
			return 0;
		}
		const val = style.borderSpacing || "";
		const parts = val.split(/\s+/);
		this.#borderSpacingBlock = parseFloat(parts.length >= 2 ? parts[1] : parts[0]) || 0;
		return this.#borderSpacingBlock;
	}

	get isFlexContainer() {
		const d = this.display;
		return d === "flex" || d === "inline-flex";
	}

	get isGridContainer() {
		const d = this.display;
		return d === "grid" || d === "inline-grid";
	}

	get flexDirection() {
		return cssKeyword(this.#style("flex-direction"), "row");
	}

	get flexWrap() {
		return cssKeyword(this.#style("flex-wrap"), "nowrap");
	}

	get gridRowStart() {
		const v = this.#style("grid-row-start");
		if (!v) return null;
		if (v.unit) return v.value;
		// Chromium Typed OM returns CSSStyleValue (no .unit) for grid line numbers
		const n = parseInt(v.toString(), 10);
		return Number.isFinite(n) ? n : null;
	}

	get gridRowEnd() {
		const v = this.#style("grid-row-end");
		if (!v) return null;
		if (v.unit) return v.value;
		const n = parseInt(v.toString(), 10);
		return Number.isFinite(n) ? n : null;
	}

	get isMulticolContainer() {
		const cc = this.#style("column-count");
		const cw = this.#style("column-width");
		return (cc && cc.unit && cc.value > 0) || (cw && cw.unit !== undefined);
	}

	get columnCount() {
		const v = this.#style("column-count");
		return v && v.unit ? v.value : null;
	}

	get columnWidth() {
		const v = this.#style("column-width");
		return v && v.unit ? v.value : null;
	}

	get columnGap() {
		const v = this.#style("column-gap");
		return v && v.unit ? v.value : null;
	}

	get rowGap() {
		const v = this.#style("row-gap");
		return v && v.unit === "px" ? v.value : null;
	}

	get columnFill() {
		return cssKeyword(this.#style("column-fill"), "balance");
	}

	get marginBlockStart() {
		if (this.#marginBlockStart === null) this.#getStyleMap();
		return this.#marginBlockStart ?? 0;
	}

	get marginBlockEnd() {
		if (this.#marginBlockEnd === null) this.#getStyleMap();
		return this.#marginBlockEnd ?? 0;
	}

	/**
	 * CSS2 §8.3.1 §3.3: the block-end margin that collapses up through this
	 * element via its last in-flow child chain. Recurses while each level has
	 * auto block-size, min-height 0, no block-end border/padding, and does not
	 * establish a new BFC; stops at (but still collects) a BFC last child.
	 */
	get collapsedMarginBlockEnd() {
		return collectThroughMarginEnd(this);
	}

	get paddingBlockStart() {
		if (this.#paddingBlockStart === null) this.#getStyleMap();
		return this.#paddingBlockStart ?? 0;
	}

	get paddingBlockEnd() {
		if (this.#paddingBlockEnd === null) this.#getStyleMap();
		return this.#paddingBlockEnd ?? 0;
	}

	get borderBlockStart() {
		if (this.#borderBlockStart === null) this.#getStyleMap();
		return this.#borderBlockStart ?? 0;
	}

	get borderBlockEnd() {
		if (this.#borderBlockEnd === null) this.#getStyleMap();
		return this.#borderBlockEnd ?? 0;
	}

	// Fragmentation CSS

	get page() {
		if (this.#pageOverride !== undefined) return this.#pageOverride;
		const val = cssKeyword(this.#style("page"), "auto");
		return val && val !== "auto" ? val : null;
	}

	set page(value) {
		this.#pageOverride = value;
	}

	get breakBefore() {
		if (this.#breakBeforeOverride !== null) return this.#breakBeforeOverride;
		return cssKeyword(this.#style("break-before"), "auto");
	}

	set breakBefore(value) {
		this.#breakBeforeOverride = value;
	}

	get breakAfter() {
		return cssKeyword(this.#style("break-after"), "auto");
	}

	get breakInside() {
		if (this.#breakInsideOverride !== null) return this.#breakInsideOverride;
		return cssKeyword(this.#style("break-inside"), "auto");
	}

	set breakInside(value) {
		this.#breakInsideOverride = value;
	}

	get boxDecorationBreak() {
		if (this.#boxDecorationBreak === null) this.#getStyleMap();
		return this.#boxDecorationBreak ?? BOX_DECORATION_SLICE;
	}

	get boxSizing() {
		if (this.#boxSizing === null) this.#getStyleMap();
		return this.#boxSizing ?? "content-box";
	}

	get orphans() {
		const v = this.#style("orphans");
		return v && v.unit ? v.value : 2;
	}

	get widows() {
		const v = this.#style("widows");
		return v && v.unit ? v.value : 2;
	}

	get counterReset() {
		return cssKeyword(this.#style("counter-reset"), "none");
	}
	get counterIncrement() {
		return cssKeyword(this.#style("counter-increment"), "none");
	}
	get counterSet() {
		return cssKeyword(this.#style("counter-set"), "none");
	}

	// Compositor-accessed styles (snapshot values so they survive detachment)

	get textAlign() {
		if (this.#textAlign === null) this.#getStyleMap();
		return this.#textAlign ?? "start";
	}

	get textAlignLast() {
		if (this.#textAlignLast === null) this.#getStyleMap();
		return this.#textAlignLast ?? "auto";
	}

	get whiteSpace() {
		if (this.#whiteSpace === null) this.#getStyleMap();
		return this.#whiteSpace ?? "normal";
	}

	/**
	 * Computed line height in px, as `getLineHeight` resolves it, read from
	 * this node's style map.
	 *
	 * @returns {number}
	 */
	get lineHeight() {
		return resolveLineHeight(this.element, (property) => this.#style(property));
	}

	/**
	 * Flatten `display: contents` so `isInlineFormattingContext` and `children`
	 * can share one display read per element. Uses the same cache rules as
	 * `#style()` until the children are built.
	 *
	 * @returns {{ nodes: Node[], displays: Array<string|null> }}
	 */
	#getFlowChildNodes() {
		const keep = this.hasContext && this.element.isConnected;
		if (
			keep &&
			this.#flowChildNodes &&
			this.#flowChildNodesEpoch === this.context.styleEpoch
		) {
			return this.#flowChildNodes;
		}
		const flow = { nodes: [], displays: [] };
		collectFlowChildNodes(this.element.childNodes, flow);
		if (keep) {
			this.#flowChildNodes = flow;
			this.#flowChildNodesEpoch = this.context.styleEpoch;
		}
		return flow;
	}

	/** @returns {LayoutNode[]} */
	get children() {
		if (this.#children !== null) return this.#children;

		// Read before the node list is released below.
		const isInlineFormattingContext = this.isInlineFormattingContext;
		const { nodes: childNodes, displays } = this.#getFlowChildNodes();
		this.#flowChildNodes = null;

		if (isInlineFormattingContext) {
			// Inline-level content only: one anonymous block box holds it all
			// (CSS 2.1 §9.2.1.1), and this element stays a block container.
			this.#children = [this.#childNode(new AnonymousBlockNode(this.element, childNodes, this))];
			return this.#children;
		}

		const kinds = childNodes.map((child, i) => classifyNode(child, displays[i]));
		const hasInline = kinds.includes(INLINE_LEVEL);
		const hasBlock = kinds.includes(BLOCK_LEVEL);

		this.#children = [];

		if (hasInline && hasBlock) {
			// Mixed content: wrap consecutive inline runs in anonymous blocks
			let inlineGroup = [];
			for (let i = 0; i < childNodes.length; i++) {
				const child = childNodes[i];
				if (kinds[i] === BLOCK_LEVEL) {
					if (inlineGroup.length > 0) {
						this.#children.push(this.#childNode(new AnonymousBlockNode(this.element, inlineGroup, this)));
						inlineGroup = [];
					}
					this.#children.push(this.#childNode(new DOMLayoutNode(child)));
				} else if (kinds[i] === INLINE_LEVEL) {
					inlineGroup.push(child);
				}
			}
			if (inlineGroup.length > 0) {
				this.#children.push(this.#childNode(new AnonymousBlockNode(this.element, inlineGroup, this)));
			}
		} else {
			// Pure block children. Push every non-skipped element — block-level,
			// or inline-level that is not an IFC (e.g. ruby/math) — matching the
			// prior element-only enumeration so nothing is dropped, over the
			// flattened stream so display:contents children are promoted.
			// Insignificant whitespace and display:none/skip classify as "skip".
			for (let i = 0; i < childNodes.length; i++) {
				const child = childNodes[i];
				if (child.nodeType === Node.ELEMENT_NODE && kinds[i] !== SKIPPED) {
					this.#children.push(this.#childNode(new DOMLayoutNode(child)));
				}
			}
		}

		return this.#children;
	}

	#childNode(node) {
		node.adoptContextFrom(this);
		return node;
	}

	setChildren(children) {
		this.#children = children;
		this.#cumulativeHeights = null;
	}

	/**
	 * Discard structure-dependent snapshots after this element's children
	 * change. The DOMLayoutNode itself stays stable so existing break tokens
	 * can still identify it when layout resumes.
	 */
	invalidateStructure() {
		this.#children = null;
		this.#flowChildNodes = null;
		this.#isInlineFormattingContext = null;
		this.#intrinsicBlockSizeCache = null;
		this.#cumulativeHeights = null;
	}

	get blockSize() {
		return measureElementBlockSize(this.element);
	}

	/**
	 * Rendered inline size (border-box width) from the browser layout. Used by
	 * flex line grouping to detect wraps and to size each item to its used main
	 * size rather than an even split of the container.
	 */
	get inlineSize() {
		return measureElementInlineSize(this.element);
	}

	/**
	 * Intrinsic content-based block size — unaffected by table-row stretching.
	 * For non-cells, equivalent to blockSize (the browser-measured rect).
	 * For table cells, measures actual content since getBoundingClientRect()
	 * reports the row-stretched height rather than intrinsic content.
	 */
	get intrinsicBlockSize() {
		if (!this.isTableCell) return this.blockSize;
		if (this.#intrinsicBlockSizeCache !== null) return this.#intrinsicBlockSizeCache;
		const contentHeight = measureCellContentBlockSize(
			this.element,
			() => this.lineHeight,
			this.isInlineFormattingContext,
		);
		const insets =
			this.paddingBlockStart +
			this.paddingBlockEnd +
			this.borderBlockStart +
			this.borderBlockEnd;
		// The computed `height`, not the resolved one: getComputedStyle reports a
		// cell's row-stretched used height.
		const specified = typedLengthToPx(this.#style("height")) ?? 0;
		const min = typedLengthToPx(this.#style("min-height")) ?? 0;
		this.#intrinsicBlockSizeCache = Math.max(contentHeight + insets, specified, min);
		return this.#intrinsicBlockSizeCache;
	}

	/** @type {Float64Array|null} Prefix sum of child block sizes (lazy, >= 20 children) */
	get cumulativeHeights() {
		if (this.#cumulativeHeights === null && this.children.length >= 20) {
			this.#cumulativeHeights = buildCumulativeHeights(this);
		}
		return this.#cumulativeHeights;
	}

	computedBlockSize(_availableInlineSize) {
		if (this.isReplacedElement || this.isMathRoot) {
			return measureElementBlockSize(this.element);
		}

		// A resolvable px length is used directly; percent/auto return null so
		// layout computes the size from content.
		return typedLengthToPx(this.#style("height"));
	}

	/**
	 * Block-direction border-box size from computed style, normalized for
	 * `box-sizing`. Returns null when `height` is auto.
	 *
	 * Prefer this over `blockSize` when an explicit CSS height is expected:
	 * it reads from the cached style snapshot, avoiding the forced reflow
	 * from `getBoundingClientRect()`.
	 */
	borderBoxBlockSize() {
		const cssHeight = this.computedBlockSize();
		if (cssHeight == null) return null;
		// Replaced elements: measureElementBlockSize already yields border-box.
		if (this.isReplacedElement || this.isMathRoot) return cssHeight;
		return this.#toBorderBox(cssHeight);
	}

	/**
	 * The box's block-size and the limits on it, as border-box px (CSS
	 * Sizing §3): `specified` is null when `height` is auto; `min` is 0 and
	 * `max` is Infinity when unset. Only px-resolvable lengths count, so
	 * percentages and keywords resolve to "no limit". A replaced element
	 * reports its rendered size, which already honours its limits.
	 */
	blockSizeLimits() {
		if (this.isReplacedElement || this.isMathRoot) {
			return { specified: measureElementBlockSize(this.element), min: 0, max: Infinity };
		}
		const length = (property) => {
			const px = typedLengthToPx(this.#style(property));
			return px == null ? null : this.#toBorderBox(px);
		};
		return {
			specified: length("height"),
			min: length("min-height") ?? 0,
			max: length("max-height") ?? Infinity,
		};
	}

	#toBorderBox(cssLength) {
		const insets =
			this.paddingBlockStart +
			this.paddingBlockEnd +
			this.borderBlockStart +
			this.borderBlockEnd;
		if (this.boxSizing === "border-box") return Math.max(cssLength, insets);
		return cssLength + insets;
	}

	get isInlineFormattingContext() {
		if (this.#isInlineFormattingContext !== null) return this.#isInlineFormattingContext;

		// An element is an inline FC if it directly contains text nodes
		// or inline-level elements (and is not replaced/table/etc.)
		if (this.isReplacedElement || this.isMathRoot || this.isTable || this.isTableRow) {
			this.#isInlineFormattingContext = false;
			return false;
		}

		let hasInlineContent = false;
		let hasBlockContent = false;

		// Flattened, so a display:contents box wrapping text/inline content
		// counts as inline content of this element.
		const { nodes, displays } = this.#getFlowChildNodes();
		for (let i = 0; i < nodes.length && !hasBlockContent; i++) {
			const child = nodes[i];
			if (child.nodeType === Node.TEXT_NODE) {
				if (hasNonCollapsibleText(child.textContent)) hasInlineContent = true;
			} else if (child.nodeType === Node.ELEMENT_NODE) {
				if (child.tagName.toLowerCase() === "br") {
					hasInlineContent = true;
					continue;
				}
				const display = displays[i];
				if (display === "none") continue;
				if (INLINE_DISPLAYS.has(display)) {
					hasInlineContent = true;
				} else {
					hasBlockContent = true;
				}
			}
		}

		this.#isInlineFormattingContext = hasInlineContent && !hasBlockContent;
		return this.#isInlineFormattingContext;
	}

	get cells() {
		if (!this.isTableRow) return [];
		return this.children;
	}
}

const BLOCK_DISPLAYS = new Set([
	"block",
	"flow-root",
	"flex",
	"grid",
	"table",
	"list-item",
	"flow-root list-item",
	"table-row-group",
	"table-header-group",
	"table-footer-group",
	"table-row",
	"table-cell",
	"table-caption",
]);

// Display types that don't participate in content flow — skipped during
// children enumeration. <colgroup>/<col> are styling-only and have no
// rendered block size, but getBoundingClientRect reports the table's height.
const SKIP_DISPLAYS = new Set(["table-column", "table-column-group", "none"]);

const SKIP_TAGS = new Set(["script", "style", "template"]);

// Child classification (classifyNode)
const BLOCK_LEVEL = "block";
const INLINE_LEVEL = "inline";
const SKIPPED = "skip";

/**
 * Classify a flattened child node as block-level, inline-level or skipped.
 * CSS Display L3 §2.5: a flow-root computes to outer display block (still
 * block-level); ruby/inline-* are inline-level. Skipped covers
 * insignificant whitespace, display:none and styling-only boxes.
 *
 * @param {Node} node
 * @param {string|null} display - The node's computed display; null for a non-element
 * @returns {"block"|"inline"|"skip"}
 */
function classifyNode(node, display) {
	if (node.nodeType === Node.TEXT_NODE) {
		return hasNonCollapsibleText(node.textContent) ? INLINE_LEVEL : SKIPPED;
	}
	if (node.nodeType !== Node.ELEMENT_NODE) return SKIPPED;
	const tag = node.tagName.toLowerCase();
	if (SKIP_TAGS.has(tag)) return SKIPPED;
	if (tag === "br") return INLINE_LEVEL;
	if (SKIP_DISPLAYS.has(display)) return SKIPPED;
	return BLOCK_DISPLAYS.has(display) ? BLOCK_LEVEL : INLINE_LEVEL;
}

/**
 * Append `childNodes` to `flow`, replacing each display:contents element
 * with its own children. CSS Display L3 §3.1: the box is removed and its
 * children render as children of the parent; contents boxes can nest.
 *
 * @param {Iterable<Node>} childNodes
 * @param {{ nodes: Node[], displays: Array<string|null> }} flow - Receives each node and, for an element, its computed display
 */
function collectFlowChildNodes(childNodes, flow) {
	for (const node of childNodes) {
		const display = node.nodeType === Node.ELEMENT_NODE ? getComputedStyle(node).display : null;
		if (display === "contents") {
			collectFlowChildNodes(node.childNodes, flow);
		} else {
			flow.nodes.push(node);
			flow.displays.push(display);
		}
	}
}
