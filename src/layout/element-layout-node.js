import { measureCellContentBlockSize } from "../measurement/block-size.js";
import { EXTENT_TOLERANCE, resolveLineHeight } from "../measurement/line-box.js";
import { isForcedBreakValue } from "../fragmentation/tokens.js";
import { computedStyleMap, HAS_TYPED_OM } from "../styles/computed-style-map.js";
import { hasNonCollapsibleText, toPx, typedLengthToPx } from "../styles/css-values.js";
import { cascadedValue } from "../styles/css-wide-keywords.js";
import { elementDeclarations } from "../styles/rule-cascade.js";
import { removeTypedAttribute, setTypedAttribute } from "../styles/typed-attr.js";
import {
	buildCumulativeHeights,
	isReplacedElement,
	MIN_CHILDREN_FOR_ESTIMATE,
} from "./layout-helpers.js";
import { AnonymousBlockBox } from "./anonymous-block-box.js";
import { flowAxes, HORIZONTAL_AXES } from "./flow-axes.js";
import { LayoutNode } from "./layout-node-base.js";
import { boxValue } from "../measurement/box-tree.js";
import { collectThroughMargins, MarginStrut } from "./margin-collapsing.js";
import { placeCells } from "./table-grid.js";

// Box decoration break (node.boxDecorationBreak)
export const BOX_DECORATION_SLICE = "slice";
export const BOX_DECORATION_CLONE = "clone";

/** Computed `display` values of inline-level boxes. */
export const INLINE_DISPLAYS = new Set([
	"inline",
	"inline-block",
	"inline-table",
	"inline-flex",
	"inline-grid",
	"ruby",
	"math",
	"inline math",
]);

// CSS Writing Modes 4 §3.2: writing-mode does not apply to these boxes; they
// lay out in their table's mode.
const TABLE_TRACK_DISPLAYS = new Set([
	"table-row-group",
	"table-header-group",
	"table-footer-group",
	"table-row",
	"table-column-group",
	"table-column",
]);

const TABLE_PART = /^(inline-)?table$|^table-(cell|row|(row|header|footer)-group)$/;

const NOT_ON_INLINES =
	/^(?:margin|padding|border|overflow|column|break|page$|contain$|(?:min-|max-)?block-size)/;

// What [data-one-column] overrides in the measurement container. The attribute
// holds the author's values.
const ONE_COLUMN_PROPERTIES = ["column-fill", "block-size", "max-block-size"];

const HAS_LOGICAL_OVERFLOW =
	typeof window !== "undefined" && window.CSS.supports("overflow-block", "hidden");
// Browsers without overflow-block/overflow-inline use overflow-y/overflow-x,
// which are the same properties in horizontal-tb.
const OVERFLOW_BLOCK = HAS_LOGICAL_OVERFLOW ? "overflow-block" : "overflow-y";
const OVERFLOW_INLINE = HAS_LOGICAL_OVERFLOW ? "overflow-inline" : "overflow-x";

function cssPx(value) {
	return typedLengthToPx(value) ?? 0;
}

// The resolved value of a percentage padding is its used px value, which
// depends on the containing block's inline size.
function resolvedPaddingPx(style, property) {
	const resolved = style.getPropertyValue(property);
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

/** Whether a table cell spans more than one row. Its own borders are not those of the cells beside it. */
function cellSpansRows(cell) {
	return (cell.element?.rowSpan ?? 1) !== 1;
}

/** The first table row from an index on, in steps of 1 or -1, looking inside row groups. */
function findRow(nodes, index, step) {
	for (let i = index; i >= 0 && i < nodes.length; i += step) {
		if (nodes[i].isTableRow) return nodes[i];
		if (!nodes[i].isTableSection) continue;
		const row = edgeRow(nodes[i].children, step);
		if (row) return row;
	}
	return null;
}

function edgeRow(nodes, step) {
	return findRow(nodes, step > 0 ? 0 : nodes.length - 1, step);
}

/**
 * Read-only LayoutNode wrapper that resolves and caches a DOM element's
 * computed styles on demand.
 *
 * @returns {ElementLayoutNode} DOM-backed layout node
 */
export class ElementLayoutNode extends LayoutNode {
	#element;
	/** @type {LayoutNode|null} */
	#parent;
	#styleMap = null;
	#disconnectedStyleMap = null;
	/** @type {{ get(property: string): CSSStyleValue|null }|null} */
	#publicStyleMap = null;
	/** @type {Record<string, object|null>|null} */
	#styleValues = null;
	#styleValuesEpoch = -1;
	/** @type {LayoutNode[]|null} */
	#children = null;
	/** @type {{ nodes: Node[], displays: Array<string|null> }|null} */
	#flowChildNodes = null;
	#flowChildNodesEpoch = -1;
	/** @type {ReturnType<typeof placeCells>|null} */
	#placedCells = null;
	#isInlineFormattingContext = null;
	/** @type {{ epoch: number, rect: DOMRect|null, intrinsicBlockSize: number|null, cumulativeHeights: Float64Array|null, padding: number[]|null, lineHeight: number|null, markerLine: number|null, tableData: { inlineSize: number, columnWidths: Array<number|null> }|null, gridRows: { rows: Array<{ start: number, end: number }>, childRows: number[], hasSpanningItems: boolean }|null }|null} */
	#box = null;
	/** @type {{ epoch: number, borderBlockStart?: number, borderBlockEnd?: number }|null} */
	#rowBorders = null;
	/** @type {number|undefined} */
	#borderSpacingBlock = undefined;
	#breakBeforeOverride = null;
	#breakInsideOverride = null;
	#pageOverride = undefined;
	#columnSpanOverride = null;
	/** @type {LayoutNode[]|null} Children searched for column spanners */
	#scannedChildren = null;
	/** @type {number|null} Container width the spanners are measured against */
	#spanningInlineSize = null;
	/** @type {number|null} Content-box block size set by setChildSpace() */
	#childBlockSpace = null;

	/**
	 * @param {Element} element - Element represented by the layout node
	 * @param {LayoutNode|null} [parent] - The parent box, which orthogonality is
	 *   judged against. Without one, the box is judged against the flow's
	 *   principal writing mode.
	 */
	constructor(element, parent = null) {
		super();
		this.#element = element;
		this.#parent = parent;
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
		const context = this.hasContext ? this.context : null;
		const epoch = context?.styleEpoch ?? 0;
		if (this.#styleValuesEpoch === epoch) return this.#styleMap;
		if (!this.element.isConnected) {
			// Detached lookahead nodes have no computed style until their segment is attached.
			if (this.#styleMap) return this.#styleMap;
			this.#disconnectedStyleMap ??= computedStyleMap(this.element);
			return this.#disconnectedStyleMap;
		}

		this.#disconnectedStyleMap = null;
		this.#styleMap ??= computedStyleMap(this.element);
		this.#styleValuesEpoch = epoch;
		this.#styleValues = context?.styleCache?.values(this.element, epoch) ?? Object.create(null);
		this.#styleValues.snapshot ??= this.#readSnapshot();
		return this.#styleMap;
	}

	get #boxStyle() {
		this.#getStyleMap();
		return this.#styleValues?.snapshot;
	}

	#readSnapshot() {
		const snapshot = {};
		const map = this.#styleMap;
		snapshot.display = cssKeyword(map.get("display"), "block");
		snapshot.textAlign = cssKeyword(map.get("text-align"), "start");
		snapshot.textAlignLast = cssKeyword(map.get("text-align-last"), "auto");
		snapshot.whiteSpace = cssKeyword(map.get("white-space"), "normal");
		snapshot.boxDecorationBreak = cssKeyword(map.get("box-decoration-break"), BOX_DECORATION_SLICE);
		snapshot.boxSizing = cssKeyword(map.get("box-sizing"), "content-box");
		snapshot.writingMode = cssKeyword(map.get("writing-mode"), "horizontal-tb");
		const axes = this.#axes;
		const parentMode =
			this.#parent?.writingMode ?? (this.hasContext ? axes.writingMode : snapshot.writingMode);
		if (TABLE_TRACK_DISPLAYS.has(snapshot.display)) snapshot.writingMode = parentMode;
		snapshot.writingModeDiffers = snapshot.writingMode !== parentMode;
		snapshot.hasOrthogonalFlow =
			flowAxes(snapshot.writingMode).blockFlow !== flowAxes(parentMode).blockFlow;
		if (snapshot.display === "inline") {
			snapshot.marginBlockStart = 0;
			snapshot.marginBlockEnd = 0;
			snapshot.paddingBlock = [0, 0];
			snapshot.borderBlockStart = 0;
			snapshot.borderBlockEnd = 0;
		} else {
			// An orthogonal box's logical sides lie across the flow, so these are
			// read from the flow's physical sides.
			const { blockStartSide: start, blockEndSide: end } = axes;
			snapshot.marginBlockStart = cssPx(map.get(`margin-${start}`));
			snapshot.marginBlockEnd = cssPx(map.get(`margin-${end}`));
			snapshot.paddingBlock = [
				typedLengthToPx(map.get(`padding-${start}`)),
				typedLengthToPx(map.get(`padding-${end}`)),
			];
			snapshot.borderBlockStart = cssBorderWidth(map, start);
			snapshot.borderBlockEnd = cssBorderWidth(map, end);
			snapshot.collapsesBorders = TABLE_PART.test(snapshot.display) &&
				cssKeyword(map.get("border-collapse"), "separate") === "collapse";
		}
		return snapshot;
	}

	/**
	 * Cache computed values for the current style epoch. A disconnected element
	 * reports the value cached while it was connected, since composition runs
	 * after the measurer releases the source, and the default for a property
	 * never read while connected. Nodes without a flow have no epoch to
	 * invalidate the cache.
	 *
	 * @param {string} property
	 * @returns {CSSStyleValue|null|undefined}
	 */
	#style(property) {
		if (this.display === "inline" && NOT_ON_INLINES.test(property)) return null;
		const map = this.#getStyleMap();
		if (!this.hasContext) return map.get(property);
		if (!this.element.isConnected) {
			const cached = this.#styleValues?.[property];
			return cached === undefined ? map.get(property) : cached;
		}
		const values = this.#styleValues;
		if (values[property] === undefined) {
			const index = ONE_COLUMN_PROPERTIES.indexOf(property);
			const authored = index < 0 ? null : this.element.getAttribute("data-one-column")?.split(";")[index];
			const isCascaded = property === "page" && this.context.pageRules;
			values[property] = authored ?? (isCascaded ? this.#cascadedPage() : map.get(property)) ?? null;
		}
		return values[property];
	}

	// CSS Page 3 §8.1: `page` does not inherit, and `auto` uses the parent's name.
	#cascadedPage() {
		const declarations = elementDeclarations(this.element, this.context.pageRules)("page");
		return { value: cascadedValue(declarations, { initial: "auto", unresolved: "auto" }) };
	}

	/**
	 * Computed values by property name, cached for the layout like the getters.
	 * After its segment leaves the document, a node still reports the values
	 * read while it was attached.
	 *
	 * @returns {{ get(property: string): CSSStyleValue|null }}
	 */
	get styleMap() {
		this.#publicStyleMap ??= Object.freeze({ get: (property) => this.#computedValue(property) });
		return this.#publicStyleMap;
	}

	#computedValue(property) {
		// The record keeps the node's box snapshot under this key.
		if (property === "snapshot") return null;
		const value = this.#style(property);
		if (value != null || !this.element.isConnected) return value ?? null;
		// The style cache stores null for a property no rule declares, which the
		// getters read as its initial value. Keep the value the browser computes.
		const computed = this.#styleMap?.get(property) ?? null;
		if (computed !== null && this.#styleValues) this.#styleValues[property] = computed;
		return computed;
	}

	get #axes() {
		return this.hasContext ? this.context.axes : HORIZONTAL_AXES;
	}

	/**
	 * The box's computed `writing-mode`, or its table's for a table row,
	 * row group, column or column group.
	 * @returns {string}
	 */
	get writingMode() {
		return this.#boxStyle?.writingMode ?? "horizontal-tb";
	}

	/**
	 * Whether the box's block flow direction differs from its parent box's.
	 * A perpendicular block axis makes it an orthogonal flow root (CSS
	 * Writing Modes 4 §7.3); the same axis reversed (`vertical-lr` inside
	 * `vertical-rl`) is not one in the spec, but is treated as monolithic
	 * by design.
	 * @returns {boolean}
	 */
	get hasOrthogonalFlow() {
		return this.#boxStyle?.hasOrthogonalFlow ?? false;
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

	#hasAutoInset(side) {
		return cssKeyword(this.#style(side), "auto") === "auto";
	}

	get establishesAbsoluteContainingBlock() {
		if (this.position !== "static") return true;
		const contain = cssKeyword(this.#style("contain"), "none");
		if (contain !== "none" && /\b(layout|content|strict|paint)\b/.test(contain)) return true;
		return cssKeyword(this.#style("transform"), "none") !== "none";
	}

	get hasAutoBlockStartInset() {
		return this.#hasAutoInset(this.#axes.blockStartSide);
	}

	get insetBlockStart() {
		return typedLengthToPx(this.#style(this.#axes.blockStartSide));
	}

	get hasStaticBlockPosition() {
		return this.hasAutoBlockStartInset && this.#hasAutoInset(this.#axes.blockEndSide);
	}

	get isSizedByContainingBlock() {
		const { blockStartSide, blockEndSide, isVertical } = this.#axes;
		const property = isVertical ? "width" : "height";
		const sizes = [this.#style(property), this.#style(`min-${property}`)];
		if (sizes.some((size) => size?.unit === "percent" || cssKeyword(size, "").includes("%"))) {
			return true;
		}
		return (
			cssKeyword(sizes[0], "auto") === "auto" &&
			!this.#hasAutoInset(blockStartSide) &&
			!this.#hasAutoInset(blockEndSide)
		);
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
		// CSS Writing Modes 4 §3.2: a block container whose writing mode differs
		// from its parent's establishes an independent formatting context.
		if (this.#boxStyle?.writingModeDiffers) return true;
		const d = this.display;
		if (
			d === "flex" ||
			d === "inline-flex" ||
			d === "grid" ||
			d === "inline-grid" ||
			d === "flow-root" ||
			d === "table" ||
			d === "inline-table" ||
			d === "table-cell" ||
			d === "table-caption" ||
			this.isAtomicInline
		) {
			return true;
		}
		// CSS Multicol §2: a multi-column container establishes one too.
		if (this.isFloating || this.isMulticolContainer) return true;
		const pos = this.position;
		if (pos === "absolute" || pos === "fixed") return true;
		// CSS Overflow 3 §3.1: `clip` on either axis establishes no formatting
		// context, and `visible` beside a scrolling axis computes to `auto`.
		const notFlow = (v) => v !== "visible" && v !== "clip";
		if (
			notFlow(cssKeyword(this.#style(OVERFLOW_BLOCK), "visible")) ||
			notFlow(cssKeyword(this.#style(OVERFLOW_INLINE), "visible"))
		) {
			return true;
		}
		const contain = cssKeyword(this.#style("contain"), "none");
		if (contain === "none") return false;
		if (/\b(layout|content|strict|paint)\b/.test(contain)) return true;
		return false;
	}

	// CSS2 §8.3.1: a last child's margin stays inside a box that its
	// min-block-size makes taller than its content.
	get hasMinBlockSize() {
		if (typedLengthToPx(this.#style("min-block-size")) == null) return false;
		const { min } = this.blockSizeLimits();
		return min > 0 && this.blockSize <= min;
	}

	// Only a container of a limited height wraps its column (CSS Flexbox §9.3).
	get hasFlexColumns() {
		if (!this.isFlexContainer || !this.flexDirection.startsWith("column") || this.flexWrap === "nowrap") return false;
		const { specified, max } = this.blockSizeLimits();
		return specified !== null || max < Infinity;
	}

	get isMathRoot() {
		return (
			this.element.namespaceURI === "http://www.w3.org/1998/Math/MathML" &&
			this.element.localName === "math"
		);
	}

	get isReplacedElement() {
		return isReplacedElement(this.element);
	}

	get isScrollable() {
		const block = cssKeyword(this.#style(OVERFLOW_BLOCK), "visible");
		const inline = cssKeyword(this.#style(OVERFLOW_INLINE), "visible");
		return block === "scroll" || block === "auto" || inline === "scroll" || inline === "auto";
	}

	get hasOverflowHidden() {
		return cssKeyword(this.#style(OVERFLOW_BLOCK), "visible") === "hidden";
	}

	get clipsBlockOverflow() {
		return cssKeyword(this.#style(OVERFLOW_BLOCK), "visible") !== "visible";
	}

	get hasExplicitBlockSize() {
		if (!HAS_TYPED_OM) return false;
		// A resolvable px length is an explicit block-size; percent (auto-behaving)
		// and `auto` are not.
		return typedLengthToPx(this.#style("block-size")) != null;
	}

	get display() {
		return this.#boxStyle?.display ?? "block";
	}

	get isTable() {
		const d = this.display;
		return d === "table" || d === "inline-table";
	}

	get isTableRow() {
		return this.display === "table-row";
	}

	/** Whether this is the group its table lays out before the body groups. */
	get isTableHeaderGroup() {
		return this.display === "table-header-group" &&
			this.#parent?.children.find(({ display }) => display === "table-header-group") === this;
	}

	/** Whether this is the group its table lays out after the body groups. */
	get isTableFooterGroup() {
		return this.display === "table-footer-group" &&
			this.#parent?.children.findLast(({ display }) => display === "table-footer-group") === this;
	}

	get isTableSection() {
		const d = this.display;
		return d === "table-row-group" || d === "table-header-group" || d === "table-footer-group";
	}

	get isTableCell() {
		return this.display === "table-cell";
	}

	/**
	 * Border-spacing along the flow's block axis for tables using the
	 * separated borders model. Returns the table's spacing for table and
	 * table-section nodes; 0 for everything else and for border-collapse:
	 * collapse tables.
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
		// CSS2 §17.6.1: border-spacing is physical — horizontal, then vertical.
		const [horizontal, vertical = horizontal] = (style.borderSpacing || "").split(/\s+/);
		this.#borderSpacingBlock = parseFloat(this.#axes.isVertical ? horizontal : vertical) || 0;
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
		return this.columnCount > 0 || this.columnWidth !== null;
	}

	get columnCount() {
		const v = this.#style("column-count");
		if (!v) return null;
		if (v.value !== undefined) return v.unit ? v.value : null;
		// Firefox Typed OM returns CSSStyleValue (no .value) for a count
		const n = parseInt(v.toString(), 10);
		return Number.isFinite(n) ? n : null;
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

	/**
	 * The rows the browser laid out for a grid container, implicit ones
	 * included, in px from its border edge, and the index of the row each
	 * child starts in. Null when the computed style does not tell where the
	 * rows are, and for a `grid-auto-flow: column` grid of several rows, whose
	 * items cannot be composed row by row.
	 *
	 * @returns {{ rows: Array<{ start: number, end: number }>, childRows: number[], hasSpanningItems: boolean }|null}
	 */
	get gridRows() {
		return boxValue(
			this,
			this.#currentBox(),
			"gridRows",
			() => this.#readGridRows(),
			({ rows, childRows }) => [...rows.map((row) => row.end), ...childRows],
		);
	}

	#readGridRows() {
		const style = getComputedStyle(this.element);
		const sizes = style.gridTemplateRows.replace(/\[.*?\]/g, "").match(/[\d.]+(?=px)/g)?.map(Number);
		if (!sizes || (sizes.length > 1 && style.gridAutoFlow.startsWith("column"))) return null;
		// Inside a multicol container, the measured grid is itself broken into columns.
		if (this.element.getClientRects().length > 1) return null;

		const axes = this.#axes;
		const { blockStart, block } = this.edges;
		const contentSize = this.blockSize - block;
		const gap = parseFloat(style.rowGap) || 0;
		let start = blockStart;
		const rows = sizes.map((size) => {
			const row = { start, end: start + size };
			start = row.end + gap;
			return row;
		});
		const free = blockStart + contentSize - rows.at(-1).end;
		const { specified, max } = this.blockSizeLimits();
		const isAutoSized = specified === null && max === Infinity;
		if ((free < -EXTENT_TOLERANCE && isAutoSized) || style.rowGap.endsWith("%")) return null;
		if (Math.abs(free) > EXTENT_TOLERANCE && /center|end|space/.test(style.alignContent)) return null;

		// Cached rects can date from another fragmentainer's layout.
		const origin = axes.blockStart(this.element.getBoundingClientRect());
		const childRows = this.children.map((child) => {
			const rect = child.isInlineNode ? child.contentRect : child.element.getBoundingClientRect();
			return startingRow(rows, axes.blockStart(rect) - origin, axes.blockEnd(rect) - origin);
		});
		return { rows, childRows, hasSpanningItems: this.children.some(spansRows) };
	}

	/**
	 * Have the measurement container put this multicol container's content in
	 * one column of the used width, so that no box or line crosses to another.
	 *
	 * @returns {void}
	 */
	measureAsOneColumn() {
		const { children } = this;
		const isMeasured = this.element.hasAttribute("data-one-column");
		if (isMeasured && this.#scannedChildren === children) return;
		this.#scannedChildren = children;
		this.#spanningInlineSize = null;
		const authored = ONE_COLUMN_PROPERTIES.map((property) => this.#style(property)).join(";");
		const spanners = children.filter((child) => !child.isColumnSpanner && child.columnSpan === "all");
		for (const { element } of spanners) element.setAttribute("data-column-spanner", "");
		if (!isMeasured) this.element.setAttribute("data-one-column", authored);
		if (!isMeasured || spanners.length > 0) this.context.layoutEpoch++;
	}

	/**
	 * Measure the children that span all columns against the container's width.
	 *
	 * @param {number} contentInlineSize - The container's content box, in CSS pixels
	 * @returns {void}
	 */
	measureSpanners(contentInlineSize) {
		if (this.#spanningInlineSize === contentInlineSize) return;
		this.#spanningInlineSize = contentInlineSize;
		const spanners = this.children.filter((child) => child.isColumnSpanner && child.element.isConnected);
		// Without a size from here, the browser has the box span the columns.
		for (const { element } of spanners) removeTypedAttribute(element, "data-spanner-inline-size");
		const sizes = spanners.map(({ element }) => parseFloat(getComputedStyle(element).inlineSize));
		for (const [i, { element }] of spanners.entries()) {
			// Computed style drops digits. A size cut short would wrap the last word.
			setTypedAttribute(element, "data-spanner-inline-size", Math.round(sizes[i] * 64) / 64);
		}
		if (spanners.length > 0) this.context.layoutEpoch++;
	}

	/**
	 * Set the CSS inline size this box is measured at, or null for its own. The
	 * caller starts a new layout epoch after its last write.
	 *
	 * @param {string|number|null} size - In CSS pixels, or a sizing keyword
	 * @returns {string|null} The size that was set before
	 */
	setMeasuredInlineSize(size) {
		const previous = this.element.getAttribute("data-fixed-inline-size");
		if (size === null) removeTypedAttribute(this.element, "data-fixed-inline-size");
		else setTypedAttribute(this.element, "data-fixed-inline-size", size);
		return previous;
	}

	/**
	 * Set the space this box gives each of its children while a handler measures
	 * them, or null for its own. The caller starts a new layout epoch likewise.
	 *
	 * @param {{ inline: number, block: number|null }|null} space - Content-box sizes in CSS pixels
	 */
	setChildSpace(space) {
		this.#childBlockSpace = space?.block ?? null;
		const insets = space && this.boxSizing === "border-box" ? this.edges : null;
		const inline = space ? space.inline + (insets?.inline ?? 0) : null;
		const block = space?.block != null ? space.block + (insets?.block ?? 0) : null;
		if (inline === null) removeTypedAttribute(this.element, "data-child-inline-space");
		else setTypedAttribute(this.element, "data-child-inline-space", inline);
		if (block === null) removeTypedAttribute(this.element, "data-child-block-space");
		else setTypedAttribute(this.element, "data-child-block-space", block);
	}

	get columnSpan() {
		return this.#columnSpanOverride ?? cssKeyword(this.#style("column-span"), "none");
	}

	set columnSpan(value) {
		this.#columnSpanOverride = value;
	}

	/** Whether this box is a child of a multicol container that spans its columns. */
	get isColumnSpanner() {
		return this.element.hasAttribute("data-column-spanner");
	}

	get columnFill() {
		return cssKeyword(this.#style("column-fill"), "balance");
	}

	get marginBlockStart() {
		return this.#boxStyle?.marginBlockStart ?? 0;
	}

	get marginBlockEnd() {
		return this.#boxStyle?.marginBlockEnd ?? 0;
	}

	/** Used inline margins of a laid-out box, both sides added up. */
	get marginInlineSize() {
		const { marginInlineStart, marginInlineEnd } = getComputedStyle(this.element);
		return parseFloat(marginInlineStart) + parseFloat(marginInlineEnd);
	}

	get paddingBlockStart() {
		return this.#paddingBlockSide(0);
	}

	get paddingBlockEnd() {
		return this.#paddingBlockSide(1);
	}

	#paddingBlockSide(index) {
		const style = this.#boxStyle;
		if (!style) return 0;
		return style.paddingBlock[index] ?? this.#resolvedPadding()[index];
	}

	// A disconnected element keeps the padding resolved while it was connected.
	#resolvedPadding() {
		if (!this.element.isConnected && this.#box?.padding) return this.#box.padding;
		return boxValue(
			this,
			this.#currentBox(),
			"padding",
			() => this.#readResolvedPadding(),
			(padding) => padding,
		);
	}

	#readResolvedPadding() {
		const style = getComputedStyle(this.element);
		return [
			resolvedPaddingPx(style, `padding-${this.#axes.blockStartSide}`),
			resolvedPaddingPx(style, `padding-${this.#axes.blockEndSide}`),
			resolvedPaddingPx(style, "padding-inline-start"),
			resolvedPaddingPx(style, "padding-inline-end"),
		];
	}

	get edges() {
		const inlineStart = this.#inlineEdge("inline-start", 2);
		const inlineEnd = this.#inlineEdge("inline-end", 3);
		const blockStart = this.paddingBlockStart + this.borderBlockStart;
		const blockEnd = this.paddingBlockEnd + this.borderBlockEnd;
		return {
			inlineStart,
			inlineEnd,
			blockStart,
			blockEnd,
			inline: inlineStart + inlineEnd,
			block: blockStart + blockEnd,
		};
	}

	#inlineEdge(side, paddingIndex) {
		const padding =
			typedLengthToPx(this.#style(`padding-${side}`)) ?? this.#resolvedPadding()[paddingIndex];
		return padding + cssBorderWidth({ get: (property) => this.#style(property) }, side);
	}

	/** The axes of the flow, with the direction of this box. */
	get axes() {
		return flowAxes(this.#axes.writingMode, cssKeyword(this.#style("direction"), "ltr"));
	}

	get borderBlockStart() {
		return this.#borderBlock("borderBlockStart");
	}

	get borderBlockEnd() {
		return this.#borderBlock("borderBlockEnd");
	}

	#borderBlock(side) {
		const style = this.#boxStyle;
		if (style?.collapsesBorders && this.hasCollapsedBorders) return this.#collapsedBorder(side);
		return style?.[side] ?? 0;
	}

	/** Whether the box is a part of a table that shares its borders with the parts beside it (CSS2 §17.6.2). */
	get hasCollapsedBorders() {
		if (!this.#boxStyle?.collapsesBorders) return false;
		return !this.isTableCell || !!this.#parent?.isTableRow;
	}

	/**
	 * CSS2 §17.6.2: cells and the table's edge each hold half of the borders
	 * they share. Rows and row groups hold none of their own.
	 */
	#collapsedBorder(side) {
		const isStart = side === "borderBlockStart";
		const own = (box) => box.#boxStyle?.[side] ?? 0;
		if (this.isTableCell) {
			return Math.max(own(this), cellSpansRows(this) ? 0 : this.#parent.#rowBorder(side)) / 2;
		}
		const row = this.isTable ? edgeRow(this.children, isStart ? 1 : -1) : null;
		if (!row) return 0;
		const cells = isStart ? row.children : [...row.children, ...row.joiningCells];
		return Math.max(row.#rowBorder(side), ...cells.map(own)) / 2;
	}

	/** The part of a cell's `borderBlockStart` that a break above its row removes. */
	get borderFromRowAbove() {
		if (!this.isTableCell || !this.hasCollapsedBorders || cellSpansRows(this)) return 0;
		return this.borderBlockStart - Math.max(...this.#parent.#edgeBorders("borderBlockStart")) / 2;
	}

	/** CSS2 §17.6.2.1: the widest of the borders that meet at an edge of this row. */
	#rowBorder(side) {
		const epoch = this.hasContext ? this.context.styleEpoch : -1;
		if (epoch < 0 || this.#rowBorders?.epoch !== epoch) this.#rowBorders = { epoch };
		this.#rowBorders[side] ??= this.#readRowBorder(side);
		return this.#rowBorders[side];
	}

	#readRowBorder(side) {
		const isStart = side === "borderBlockStart";
		const step = isStart ? -1 : 1;
		const beside = (node) => {
			const siblings = node.#parent?.children ?? [];
			return findRow(siblings, siblings.indexOf(node) + step, step);
		};
		const section = this.#parent?.isTableSection ? this.#parent : null;
		const table = section ? section.#parent : this.#parent;
		const neighbor = beside(this) ?? (section && beside(section));
		const widths = this.#edgeBorders(side);
		if (neighbor) widths.push(...neighbor.#edgeBorders(isStart ? "borderBlockEnd" : "borderBlockStart"));
		else if (table?.isTable) widths.push(table.#boxStyle?.[side] ?? 0);
		return Math.max(0, ...widths);
	}

	#edgeBorders(side) {
		const boxes = [this, ...this.children.filter((cell) => !cellSpansRows(cell))];
		const group = this.#parent;
		if (group?.isTableSection && group.children.at(side === "borderBlockStart" ? 0 : -1) === this) boxes.push(group);
		return boxes.map((box) => box.#boxStyle?.[side] ?? 0);
	}

	/**
	 * An inside marker is inline content of its list item. Before a block-level
	 * child it takes a line of its own, which no child node represents, so the
	 * line is read as the space above that child.
	 */
	get markerLineBlockSize() {
		if (!this.display.endsWith("list-item") || this.isMulticolContainer) return 0;
		if (cssKeyword(this.styleMap.get("list-style-position"), "outside") !== "inside") return 0;
		// A segment's lookahead box is detached and has no geometry.
		if (!this.element.isConnected) return 0;
		// An empty inline, such as an anchor, makes no line apart from the marker's.
		const first = this.children.find(
			(child) => !child.isOutOfFlow && child.inlineItemsData?.textContent !== "",
		);
		if (!first?.element) return 0;
		// A float before the child sits on the marker's line and is laid out in flow.
		if (this.children.slice(0, this.children.indexOf(first)).some((child) => child.isFloating)) return 0;
		return boxValue(
			this,
			this.#currentBox(),
			"markerLine",
			() => (this.#hasMarker() ? this.#readMarkerLine(first) : 0),
			(size) => [size],
		);
	}

	#hasMarker() {
		const { content, listStyleType, listStyleImage } = getComputedStyle(this.element, "::marker");
		if (content === "normal" && listStyleImage !== "none") return true;
		// A marker of only spaces makes no line.
		return !/^(none|" *")$/.test(content === "normal" ? listStyleType : content);
	}

	#readMarkerLine(first) {
		const start = (node) => this.#axes.blockStart(node.element.getClientRects()[0]);
		const margin = new MarginStrut();
		for (const m of [first.marginBlockStart, ...collectThroughMargins(first)]) margin.append(m);
		const size =
			start(first) - start(this) - this.borderBlockStart - this.paddingBlockStart - margin.resolve();
		// Native columns can break after the marker and start the child higher up.
		return size < 0 ? this.lineHeight : size;
	}

	// Fragmentation CSS

	get isAtomicInline() {
		return this.display !== "inline" && INLINE_DISPLAYS.has(this.display);
	}

	// CSS Page 3 §8.1: `page` applies to boxes that create class A break
	// points, which inline-level boxes do not.
	get page() {
		if (this.#pageOverride !== undefined) return this.#pageOverride;
		if (this.isAtomicInline) return null;
		const val = cssKeyword(this.#style("page"), "auto");
		return val && val !== "auto" ? val : null;
	}

	get usedPage() {
		return this.page ?? this.#parent?.usedPage ?? null;
	}

	set page(value) {
		this.#pageOverride = value;
	}

	get breakBefore() {
		const value = this.#breakBeforeOverride ?? cssKeyword(this.#style("break-before"), "auto");
		// CSS Multicol §6: a spanner ends the row of columns before it.
		return this.isColumnSpanner && !isForcedBreakValue(value) ? "column" : value;
	}

	set breakBefore(value) {
		this.#breakBeforeOverride = value;
	}

	get breakAfter() {
		if (this.isColumnSpanner) return "column";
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
		return this.#boxStyle?.boxDecorationBreak ?? BOX_DECORATION_SLICE;
	}

	get boxSizing() {
		return this.#boxStyle?.boxSizing ?? "content-box";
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
		return this.#boxStyle?.textAlign ?? "start";
	}

	get textAlignLast() {
		return this.#boxStyle?.textAlignLast ?? "auto";
	}

	get whiteSpace() {
		return this.#boxStyle?.whiteSpace ?? "normal";
	}

	/**
	 * Computed line height in px, as `getLineHeight` resolves it, read from
	 * this node's style map. `line-height: normal` resolves from the element's
	 * line boxes, so the value is kept in the box record.
	 *
	 * @returns {number}
	 */
	get lineHeight() {
		return boxValue(
			this,
			this.#currentBox(),
			"lineHeight",
			() => this.#readLineHeight(),
			(value) => [value],
		);
	}

	#readLineHeight() {
		return resolveLineHeight(this.element, (property) => this.#style(property), this.#axes);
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
		if (keep && this.#flowChildNodes && this.#flowChildNodesEpoch === this.context.styleEpoch) {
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

	/** @returns {LayoutNode[]} In layout order, which for a table is not always the source order */
	get children() {
		if (this.#children !== null) return this.#children;

		// Read before the node list is released below.
		const isInlineFormattingContext = this.isInlineFormattingContext;
		const { nodes: childNodes, displays } = this.#getFlowChildNodes();
		this.#flowChildNodes = null;

		if (isInlineFormattingContext) {
			// Inline-level content only: one anonymous block box holds it all
			// (CSS 2.1 §9.2.1.1), and this element stays a block container.
			this.#children = [this.#childNode(new AnonymousBlockBox(this.element, childNodes, this))];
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
						this.#children.push(
							this.#childNode(new AnonymousBlockBox(this.element, inlineGroup, this)),
						);
						inlineGroup = [];
					}
					this.#children.push(this.#childNode(new ElementLayoutNode(child, this)));
				} else if (kinds[i] === INLINE_LEVEL) {
					inlineGroup.push(child);
				}
			}
			if (inlineGroup.length > 0) {
				this.#children.push(
					this.#childNode(new AnonymousBlockBox(this.element, inlineGroup, this)),
				);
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
					this.#children.push(this.#childNode(new ElementLayoutNode(child, this)));
				}
			}
		}

		if (this.isTable) this.#children = inTableOrder(this.#children);
		return this.#children;
	}

	#childNode(node) {
		node.adoptContextFrom(this);
		return node;
	}

	setChildren(children) {
		this.#children = children;
		this.#placedCells = null;
		if (this.#box) this.#box.cumulativeHeights = null;
	}

	/**
	 * Discard structure-dependent snapshots after this element's children
	 * change. The ElementLayoutNode itself stays stable so existing break tokens
	 * can still identify it when layout resumes.
	 */
	invalidateStructure() {
		this.#children = null;
		this.#placedCells = null;
		this.#flowChildNodes = null;
		this.#isInlineFormattingContext = null;
		if (this.#box) {
			this.#box.intrinsicBlockSize = null;
			this.#box.cumulativeHeights = null;
			this.#box.tableData = null;
			this.#box.gridRows = null;
		}
	}

	// A node with no flow context gets a fresh record on every call, so each
	// of its box reads is live.
	#currentBox() {
		const epoch = this.hasContext ? this.context.layoutEpoch : -1;
		if (epoch < 0 || this.#box?.epoch !== epoch) {
			this.#box = {
				epoch,
				rect: null,
				intrinsicBlockSize: null,
				cumulativeHeights: null,
				padding: null,
				lineHeight: null,
				markerLine: null,
				tableData: null,
				gridRows: null,
			};
		}
		return this.#box;
	}

	get #rect() {
		const axes = this.#axes;
		return boxValue(
			this,
			this.#currentBox(),
			"rect",
			() => this.element.getBoundingClientRect(),
			(rect) => [axes.blockSize(rect), axes.inlineSize(rect)],
		);
	}

	get blockSize() {
		return this.#axes.blockSize(this.#rect);
	}

	/**
	 * Rendered inline size (border-box width) from the browser layout. Used by
	 * flex line grouping to detect wraps and to size each item to its used main
	 * size rather than an even split of the container.
	 */
	get inlineSize() {
		return this.#axes.inlineSize(this.#rect);
	}

	/**
	 * Intrinsic content-based block size — unaffected by table-row stretching.
	 * For non-cells, equivalent to blockSize (the browser-measured rect).
	 * For table cells, measures actual content since getBoundingClientRect()
	 * reports the row-stretched height rather than intrinsic content.
	 */
	get intrinsicBlockSize() {
		if (!this.isTableCell) return this.blockSize;
		return boxValue(
			this,
			this.#currentBox(),
			"intrinsicBlockSize",
			() => this.#readCellIntrinsicBlockSize(),
			(value) => [value],
		);
	}

	#readCellIntrinsicBlockSize() {
		const axes = this.#axes;
		const contentBlockSize = measureCellContentBlockSize(this.element, () => this.lineHeight, {
			inlineOnly: this.isInlineFormattingContext,
			axes,
			perpendicular: flowAxes(this.writingMode).isVertical !== axes.isVertical,
		});
		const insets =
			this.paddingBlockStart + this.paddingBlockEnd + this.borderBlockStart + this.borderBlockEnd;
		// The computed size, not the resolved one: getComputedStyle reports a
		// cell's row-stretched used size.
		const sizeProperty = axes.isVertical ? "width" : "height";
		const ownSize = this.#toBorderBox(typedLengthToPx(this.#style(sizeProperty)) ?? 0);
		// CSS 2.1 §17.5.3: a row's `height` is a minimum for its cells too.
		// The rendered box is smaller when quirks mode counts the insets in
		// `height`, or when borders collapse.
		const specified = Math.min(Math.max(ownSize, this.#parent?.computedBlockSize() ?? 0), this.blockSize);
		const min = typedLengthToPx(this.#style(`min-${sizeProperty}`)) ?? 0;
		return Math.max(contentBlockSize + insets, specified, min);
	}

	/** @type {Float64Array|null} Prefix sum of child block sizes (lazy, >= 20 children) */
	get cumulativeHeights() {
		if (this.children.length < MIN_CHILDREN_FOR_ESTIMATE) return null;
		const box = this.#currentBox();
		box.cumulativeHeights ??= buildCumulativeHeights(this);
		return box.cumulativeHeights;
	}

	/**
	 * Replaced elements, math roots and orthogonal flow roots size from
	 * rendering: an orthogonal box's own block-size lies on the wrong axis for
	 * its parent's flow.
	 */
	get #hasRenderedBlockSize() {
		return this.isReplacedElement || this.isMathRoot || this.hasOrthogonalFlow;
	}

	computedBlockSize(_availableInlineSize) {
		if (this.#hasRenderedBlockSize) return this.blockSize;

		// A resolvable px length is used directly; percent/auto return null so
		// layout computes the size from content.
		return typedLengthToPx(this.#style("block-size"));
	}

	/**
	 * Block-direction border-box size from computed style, normalized for
	 * `box-sizing`. Returns null when `block-size` is auto.
	 *
	 * Prefer this over `blockSize` when an explicit CSS block-size is expected:
	 * it reads from the cached style snapshot, avoiding the forced reflow
	 * from `getBoundingClientRect()`.
	 */
	borderBoxBlockSize() {
		const cssBlockSize = this.computedBlockSize();
		if (cssBlockSize == null) return null;
		// Rendered sizes: blockSize already yields border-box.
		if (this.#hasRenderedBlockSize) return cssBlockSize;
		return this.#toBorderBox(cssBlockSize);
	}

	/**
	 * The box's block-size and the limits on it, as border-box px (CSS
	 * Sizing §3): `specified` is null when `block-size` is auto; `min` is 0
	 * and `max` is Infinity when unset. Only px-resolvable lengths count, so
	 * percentages and keywords resolve to "no limit". A replaced element or
	 * orthogonal flow root reports its rendered size, which already honours
	 * its limits.
	 */
	blockSizeLimits() {
		if (this.#hasRenderedBlockSize) {
			return {
				specified: this.blockSize,
				min: 0,
				max: Infinity,
			};
		}
		const length = (property) => {
			const px = typedLengthToPx(this.#style(property));
			return px == null ? null : this.#toBorderBox(px);
		};
		return {
			specified: length("block-size"),
			min: length("min-block-size") ?? 0,
			max: length("max-block-size") ?? Infinity,
		};
	}

	resolvedBlockSizeLimits() {
		const limits = this.blockSizeLimits();
		const base = this.#hasRenderedBlockSize ? null : this.#percentageBase();
		if (base === null) return limits;
		const percentage = (property) => {
			const value = String(this.#style(property));
			if (!value.includes("%")) return null;
			const px = toPx(value.replace(/([\d.]+)%/g, (_, number) => `${(number / 100) * base}px`));
			return px === null ? null : this.#toBorderBox(Math.max(0, px));
		};
		return {
			specified: percentage("block-size") ?? limits.specified,
			min: percentage("min-block-size") ?? limits.min,
			max: percentage("max-block-size") ?? limits.max,
		};
	}

	/** The content-box height of the parent, or null when it is automatic or not the containing block. */
	#percentageBase() {
		const parent = this.#parent;
		if (!parent || this.isAbsolutelyPositioned || parent.hasOrthogonalFlow) return null;
		if (parent instanceof ElementLayoutNode && parent.#childBlockSpace !== null) return parent.#childBlockSpace;
		if (parent.isGridContainer || TABLE_PART.test(parent.display)) return null;
		const { specified, min, max } = parent.resolvedBlockSizeLimits();
		if (specified === null) return null;
		return Math.max(min, Math.min(specified, max)) - parent.edges.block;
	}

	#toBorderBox(cssLength) {
		const insets =
			this.paddingBlockStart + this.paddingBlockEnd + this.borderBlockStart + this.borderBlockEnd;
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

	get #cellPlacement() {
		this.#placedCells ??= placeCells(this.children.filter((child) => child.isTableRow));
		return this.#placedCells;
	}

	/**
	 * The table's used inline size and those of its columns, border-box px. A
	 * column that only cells spanning several columns cover is null.
	 *
	 * @returns {{ inlineSize: number, columnWidths: Array<number|null> }}
	 */
	get tableData() {
		return boxValue(
			this,
			this.#currentBox(),
			"tableData",
			() => this.#readTableData(),
			({ inlineSize, columnWidths }) => [inlineSize, ...columnWidths],
		);
	}

	#readTableData() {
		const columnWidths = [];
		for (const group of [this, ...this.children.filter((child) => child.isTableSection)]) {
			const { columnCells } = group.#cellPlacement;
			for (let i = 0; i < columnCells.length; i++) {
				columnWidths[i] ??= columnCells[i]?.inlineSize ?? null;
			}
		}
		return { inlineSize: this.inlineSize, columnWidths };
	}

	/**
	 * The cells spanning into one of this table's or row group's rows from the
	 * rows before it.
	 *
	 * @param {LayoutNode} row
	 * @returns {import("./table-grid.js").SpanningCell[]}
	 */
	spanningCells(row) {
		return this.#cellPlacement.spanningCells.get(row) ?? [];
	}

	/**
	 * The cells joining this row to others in its row group: its own that span
	 * into later rows, and those spanning in from earlier ones.
	 *
	 * @returns {Set<LayoutNode>}
	 */
	get joiningCells() {
		const group = this.#parent;
		if (!group?.isTable && !group?.isTableSection) return new Set();
		return group.#cellPlacement.joiningCells.get(this) ?? new Set();
	}
}

/**
 * CSS2 §17.2, §17.4.1: a table shows its top captions, its first header group,
 * its body, its first footer group and its bottom captions, in that order.
 * Further header and footer groups are part of the body.
 *
 * @param {LayoutNode[]} children - In source order
 * @returns {LayoutNode[]}
 */
function inTableOrder(children) {
	const header = children.find(({ display }) => display === "table-header-group");
	const footer = children.find(({ display }) => display === "table-footer-group");
	const rank = (child) => {
		if (child.display === "table-caption") return child.styleMap.get("caption-side")?.value === "bottom" ? 4 : 0;
		if (child === header) return 1;
		return child === footer ? 3 : 2;
	};
	return children.toSorted((a, b) => rank(a) - rank(b));
}

/** Whether a grid item is placed over more than one row. */
function spansRows(item) {
	if (item.isInlineNode) return false;
	const { gridRowStart, gridRowEnd } = getComputedStyle(item.element);
	const span = /span (\d+)/.exec(`${gridRowStart} ${gridRowEnd}`);
	return span ? span[1] > 1 : Math.abs(gridRowEnd - gridRowStart) > 1;
}

/**
 * The first row that shares more than half of itself or of the box with it.
 * Alignment, margins and transforms all move a box's edges off its row's.
 */
function startingRow(rows, start, end) {
	const index = rows.findIndex(
		(row) =>
			Math.min(row.end, end) - Math.max(row.start, start) >
			Math.min(row.end - row.start, end - start) / 2,
	);
	if (index !== -1) return index;
	return Math.max(0, rows.findLastIndex((row) => row.start <= start + EXTENT_TOLERANCE));
}

export const BLOCK_DISPLAYS = new Set([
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
 * Whether a connected node belongs in an anonymous block with its inline
 * siblings. An inline element broken by a block (CSS2 §9.2.1.1) does not.
 *
 * @param {Node} node
 * @returns {boolean}
 */
export function isInlineContent(node) {
	if (node.nodeType !== Node.ELEMENT_NODE) return classifyNode(node, null) === INLINE_LEVEL;
	const style = getComputedStyle(node);
	if (style.display === "contents" || classifyNode(node, style.display) !== INLINE_LEVEL) return false;
	return style.display !== "inline" || !isBrokenByBlock(node, style);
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
	collectFlow(childNodes, flow, []);
}

/**
 * Flatten `childNodes` into `flow`, promoting inline elements broken by an
 * in-flow block (CSS2 §9.2.1.1) when they do not share a line with a sibling.
 * Returns the inline-edge summary of each promoted child index, or null.
 *
 * @param {Iterable<Node>} childNodes
 * @param {{ nodes: Node[], displays: Array<string|null> }} flow
 * @param {Array<CSSStyleDeclaration|null>} styles - Parallel computed styles
 * @returns {Map<number, { leadingInline: boolean, trailingInline: boolean }>|null}
 */
function collectFlow(childNodes, flow, styles) {
	const candidates = [];
	flattenFlowChildNodes(childNodes, flow, styles, candidates);
	if (candidates.length === 0) return null;

	const edges = new Map();
	for (const index of candidates) {
		const info = brokenInlineEdges(flow.nodes[index]);
		if (info) edges.set(index, info);
	}
	if (edges.size === 0) return null;

	const promoted = new Map();
	for (const [index, info] of edges) {
		const sharesBefore = info.leadingInline && adjacentInlineEdge(flow, styles, edges, index, -1);
		const sharesAfter = info.trailingInline && adjacentInlineEdge(flow, styles, edges, index, 1);
		if (!sharesBefore && !sharesAfter) {
			flow.displays[index] = "block";
			promoted.set(index, info);
		}
	}
	return promoted.size > 0 ? promoted : null;
}

function flattenFlowChildNodes(childNodes, flow, styles, candidates) {
	for (const node of childNodes) {
		const style = node.nodeType === Node.ELEMENT_NODE ? getComputedStyle(node) : null;
		const display = style?.display ?? null;
		if (display === "contents") {
			flattenFlowChildNodes(node.childNodes, flow, styles, candidates);
		} else {
			const index = flow.nodes.length;
			flow.nodes.push(node);
			flow.displays.push(display);
			styles.push(style);
			if (display === "inline" && isBrokenByBlock(node, style)) {
				candidates.push(index);
			}
		}
	}
}

function isOutOfFlowStyle(style) {
	return style.float !== "none" || style.position === "absolute" || style.position === "fixed";
}

function isInFlowBlock(display, style) {
	return BLOCK_DISPLAYS.has(display) && !display.startsWith("table-") && !isOutOfFlowStyle(style);
}

function isBrokenByBlock(element, style) {
	if (element.childElementCount === 0) return false;
	if (
		style.whiteSpaceCollapse !== "collapse" ||
		style.marginInline !== "0px" ||
		style.paddingInline !== "0px" ||
		style.borderInlineWidth !== "0px"
	) {
		return false;
	}
	return hasBrokenBlockChild(element);
}

function hasBrokenBlockChild(element) {
	for (const child of element.children) {
		const style = getComputedStyle(child);
		const { display } = style;
		if (display === "contents") {
			if (child.childElementCount > 0 && hasBrokenBlockChild(child)) return true;
		} else if (display === "inline") {
			if (isBrokenByBlock(child, style)) return true;
		} else if (isInFlowBlock(display, style)) {
			return true;
		}
	}
	return false;
}

function brokenInlineEdges(element) {
	const flow = { nodes: [], displays: [] };
	const styles = [];
	const promoted = collectFlow(element.childNodes, flow, styles);
	let firstBlock = -1;
	let lastBlock = -1;
	for (let i = 0; i < flow.nodes.length; i++) {
		if (promoted?.has(i) || (styles[i] && isInFlowBlock(flow.displays[i], styles[i]))) {
			if (firstBlock === -1) firstBlock = i;
			lastBlock = i;
		}
	}
	if (firstBlock === -1) return null;

	const hasInlineIn = (start, end) => {
		for (let i = start; i < end; i++) {
			const kind = classifyNode(flow.nodes[i], flow.displays[i]);
			if (kind === INLINE_LEVEL && !(styles[i] && isOutOfFlowStyle(styles[i]))) return true;
		}
		return false;
	};

	return {
		leadingInline: hasInlineIn(0, firstBlock) || Boolean(promoted?.get(firstBlock)?.leadingInline),
		trailingInline:
			hasInlineIn(lastBlock + 1, flow.nodes.length) ||
			Boolean(promoted?.get(lastBlock)?.trailingInline),
	};
}

function adjacentInlineEdge(flow, styles, edges, index, step) {
	for (let i = index + step; i >= 0 && i < flow.nodes.length; i += step) {
		const kind = classifyNode(flow.nodes[i], flow.displays[i]);
		if (kind === SKIPPED) continue;
		if (styles[i] && isOutOfFlowStyle(styles[i])) continue;
		const info = edges.get(i);
		if (info) return step < 0 ? info.trailingInline : info.leadingInline;
		return kind === INLINE_LEVEL;
	}
	return false;
}
