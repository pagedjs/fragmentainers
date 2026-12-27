import { collectThroughMarginEnd } from "./margin-collapsing.js";

/** @import { FlowContext } from "../fragmentation/flow-context.js" */
/** @import { LayoutEdges } from "../handlers/handler.js" */

const EMPTY_STYLE_MAP = Object.freeze({ get: () => null });

/**
 * Abstract base class for layout nodes. Implements the full LayoutNode
 * interface as getters with neutral defaults — the interface becomes real
 * code rather than a JSDoc typedef. Concrete node classes (`DOMLayoutNode`,
 * `AnonymousBlockNode`, `FlowThreadNode`) extend this and override only the
 * getters where the default is incorrect.
 *
 * Layout algorithms only read from LayoutNode — nodes are treated as
 * immutable style/structure snapshots. Subclasses are free to add setters
 * (e.g. `DOMLayoutNode.setChildren`) for flow-thread / anonymous-box
 * wrapping, but those are outside the base interface.
 *
 * @returns {LayoutNode} Layout node with neutral defaults
 */
export class LayoutNode {
	#context = null;

	/**
	 * The FlowContext of the flow this node belongs to (handlers, clone
	 * map). Set on root nodes by whoever creates them; children inherit
	 * it at construction via adoptContextFrom(). Throws when unset so a
	 * node-creation path that forgot to propagate fails loudly.
	 *
	 * @returns {FlowContext}
	 */
	get context() {
		if (this.#context === null) {
			throw new Error(`LayoutNode ${this.debugName} has no flow context`);
		}
		return this.#context;
	}

	set context(value) {
		this.#context = value;
	}

	get hasContext() {
		return this.#context !== null;
	}

	/**
	 * Inherit the parent's context (which may still be unset).
	 * @param {LayoutNode} parent
	 */
	adoptContextFrom(parent) {
		this.#context = parent.#context;
	}

	/** @returns {LayoutNode[]} */
	get children() {
		return [];
	}

	/**
	 * True for the anonymous box that holds a block container's inline-level
	 * content (CSS 2.1 §9.2.1.1). Inline content is laid out line by line by
	 * the inline algorithm; the containing block container owns the box —
	 * its size, decorations and fragmentation — so every element node,
	 * whether its children are block-level or inline-level, is a block
	 * container to the driver.
	 */
	get isInlineNode() {
		return false;
	}

	/** @returns {Element|null} */
	get element() {
		return null;
	}

	get debugName() {
		return "[layout-node]";
	}

	get blockSize() {
		return 0;
	}

	/** @returns {number|null} */
	computedBlockSize() {
		return null;
	}

	/** @returns {number|null} */
	borderBoxBlockSize() {
		return null;
	}

	blockSizeLimits() {
		return { specified: null, min: 0, max: Infinity };
	}

	/**
	 * @overload
	 * @param {string} name - Property name without the leading `--`
	 * @returns {string|null}
	 */
	getCustomProperty() {
		return null;
	}

	/**
	 * Read-only access to computed values, by property name. `get()` returns
	 * null for a property without a value, and for a node without an element.
	 *
	 * @returns {{ get(property: string): CSSStyleValue|null }}
	 */
	get styleMap() {
		return EMPTY_STYLE_MAP;
	}

	/**
	 * Border plus padding on each logical side.
	 *
	 * @returns {LayoutEdges}
	 */
	get edges() {
		return { inlineStart: 0, inlineEnd: 0, blockStart: 0, blockEnd: 0 };
	}

	/** Whether the children can be read. Segment lookahead boxes have no computed child styles until mounted. */
	get isMounted() {
		return true;
	}

	get isInlineFormattingContext() {
		return false;
	}
	get isReplacedElement() {
		return false;
	}
	get isMathRoot() {
		return false;
	}
	get isScrollable() {
		return false;
	}
	get hasOverflowHidden() {
		return false;
	}
	/** Whether content past the box's block-end is out of sight. */
	get clipsBlockOverflow() {
		return false;
	}
	get hasExplicitBlockSize() {
		return false;
	}
	/** @returns {string} */
	get writingMode() {
		return "horizontal-tb";
	}
	/**
	 * Whether the box's block flow direction differs from its parent box's.
	 * @returns {boolean}
	 */
	get hasOrthogonalFlow() {
		return false;
	}
	// CSS2 §8.3.1 / §4.2: a box that establishes a new block formatting
	// context does not margin-collapse with its in-flow children.
	get establishesBlockFormattingContext() {
		return false;
	}
	get isFloating() {
		return false;
	}
	/** @returns {string} The computed `float` */
	get floatSide() {
		return "none";
	}
	/** @returns {string} The computed `clear` */
	get clear() {
		return "none";
	}
	/**
	 * Viewport block offsets of the border box as it is now, to compare with
	 * those of another box or line. Null for a node without a box of its own.
	 *
	 * @returns {{ start: number, end: number }|null}
	 */
	get blockEdges() {
		return null;
	}
	/**
	 * Viewport block offset where the measured content of a float's flow starts.
	 *
	 * @returns {number|null}
	 */
	get flowBlockStart() {
		return null;
	}
	/** @returns {boolean} */
	get isAbsolutelyPositioned() {
		return this.position === "absolute";
	}
	/**
	 * Whether this box establishes a containing block for absolutely positioned
	 * descendants (CSS Positioned Layout L3 §2.1).
	 * @returns {boolean}
	 */
	get establishesAbsoluteContainingBlock() {
		return this.position !== "static";
	}
	/**
	 * Whether the block-start inset is auto.
	 * @returns {boolean}
	 */
	get hasAutoBlockStartInset() {
		return true;
	}
	/**
	 * Resolved block-start inset in CSS pixels, or null when auto or unresolved.
	 * @returns {number|null}
	 */
	get insetBlockStart() {
		return null;
	}
	/**
	 * Whether both block-axis insets are auto, which leaves the box where it
	 * would be in flow (CSS2 §10.6.4).
	 * @returns {boolean}
	 */
	get hasStaticBlockPosition() {
		return true;
	}
	/**
	 * The space beside an out-of-flow box when its inline insets are auto, from
	 * the content edges of the page, and the `direction` of its parent.
	 *
	 * @overload
	 * @param {LayoutNode} container - The parent box
	 * @param {LayoutNode} root
	 * @returns {{ inlineStart: number, inlineEnd: number, direction: string }}
	 */
	staticInlineEdges() {
		return { inlineStart: 0, inlineEnd: 0, direction: "ltr" };
	}
	/**
	 * Whether the block size of an absolutely positioned box comes from its
	 * containing block instead of its content or a fixed length.
	 * @returns {boolean}
	 */
	get isSizedByContainingBlock() {
		return false;
	}
	get isOutOfFlow() {
		return this.isFloating || this.isAbsolutelyPositioned || this.position === "fixed";
	}
	// Block-size is "auto" (does not block last-child margin collapse) unless an
	// explicit non-auto block-size is set.
	get hasAutoBlockSize() {
		return !this.hasExplicitBlockSize;
	}
	// A non-zero min-block-size blocks last-child margin collapse (CSS2 §8.3.1
	// §3.3); the initial value 0 does not.
	get hasMinBlockSize() {
		return false;
	}
	get isTable() {
		return false;
	}
	get isTableRow() {
		return false;
	}
	get isTableHeaderGroup() {
		return false;
	}
	get isTableFooterGroup() {
		return false;
	}
	get isFlexContainer() {
		return false;
	}
	get isGridContainer() {
		return false;
	}
	get isColumnSpanner() {
		return false;
	}
	get isMulticolContainer() {
		return false;
	}

	get marginBlockStart() {
		return 0;
	}
	get marginBlockEnd() {
		return 0;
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
		return 0;
	}
	get paddingBlockEnd() {
		return 0;
	}
	get borderBlockStart() {
		return 0;
	}
	get borderBlockEnd() {
		return 0;
	}
	get hasCollapsedBorders() {
		return false;
	}
	get borderFromRowAbove() {
		return 0;
	}
	get borderSpacingBlock() {
		return 0;
	}
	/**
	 * Block size of the line an inside list marker takes above a block-level
	 * first child.
	 * @returns {number}
	 */
	get markerLineBlockSize() {
		return 0;
	}
	get boxSizing() {
		return "content-box";
	}

	/** @returns {boolean} */
	get isAtomicInline() {
		return false;
	}
	/** @returns {string|null} */
	get page() {
		return null;
	}
	get breakBefore() {
		return "auto";
	}
	get breakAfter() {
		return "auto";
	}
	get breakInside() {
		return "auto";
	}
	// "slice" matches BOX_DECORATION_SLICE in layout-node.js — kept as a
	// literal here so the base class has no dependency on that module.
	get boxDecorationBreak() {
		return "slice";
	}
	get orphans() {
		return 2;
	}
	get widows() {
		return 2;
	}

	get flexDirection() {
		return "row";
	}
	get flexWrap() {
		return "nowrap";
	}
	/** Whether this is a column flex container whose items can wrap into more columns. */
	get hasFlexColumns() {
		return false;
	}
	/** @returns {number|null} */
	get gridRowStart() {
		return null;
	}
	/** @returns {number|null} */
	get gridRowEnd() {
		return null;
	}
	/** @returns {{ rows: Array<{ start: number, end: number }>, childRows: number[], hasSpanningItems: boolean }|null} */
	get gridRows() {
		return null;
	}
	/** @returns {number|null} */
	get columnCount() {
		return null;
	}
	/** @returns {number|null} */
	get columnWidth() {
		return null;
	}
	/** @returns {number|null} */
	get columnGap() {
		return null;
	}
	/** Used gap between the columns of a multicol container, in CSS pixels. */
	get multicolGap() {
		return 0;
	}
	/** @returns {number|null} */
	get rowGap() {
		return null;
	}
	get columnFill() {
		return "balance";
	}
	/**
	 * Whether this is an anonymous flow thread standing in for a container's
	 * children, with no box of its own.
	 * @returns {boolean}
	 */
	get isFlowThread() {
		return false;
	}
	/**
	 * Whether adjoining margins of this node's in-flow children collapse
	 * (CSS2 §8.3.1). Those of flex items do not (CSS Flexbox §3).
	 * @returns {boolean}
	 */
	get collapsesChildMargins() {
		return !this.isFlexContainer;
	}
	/**
	 * Gutter between adjacent in-flow children in the block direction.
	 * @returns {number}
	 */
	get childGapBlock() {
		return this.isFlexContainer ? (this.rowGap ?? 0) : 0;
	}
	/** @returns {{items: object[], textContent: string}|null} */
	get inlineItemsData() {
		return null;
	}
	/** @returns {import("../measurement/line-box.js").MeasuredLines} */
	measureLines() {
		return {
			count: 0,
			lineHeight: 0,
			firstLineHeight: 0,
			blockStarts: [],
			inkBlockStarts: [],
			inkBlockSizes: [],
			boundaries: [],
		};
	}
	/** @returns {object[]} Inline items still in the measured layout */
	get measuredItems() {
		return this.inlineItemsData?.items ?? [];
	}
	/** @returns {number[]} Ink start of each line in the viewport as it is now */
	lineBlockStarts() {
		return this.measureLines().inkBlockStarts;
	}
	/** @returns {number[]} MeasuredLines.boundaries in the viewport as it is now */
	lineBoundaries() {
		return this.measureLines().boundaries;
	}
	/** @returns {number|null} */
	get contentBoxExtent() {
		return null;
	}
	/** @returns {LayoutNode[]} */
	get cells() {
		return [];
	}
	/** @returns {{ inlineSize: number, columnWidths: Array<number|null> }|null} */
	get tableData() {
		return null;
	}
	/** @returns {import("./table-grid.js").SpanningCell[]} */
	spanningCells(_row) {
		return [];
	}
	/** @returns {Set<LayoutNode>} */
	get joiningCells() {
		return new Set();
	}
	get position() {
		return "static";
	}

	get counterReset() {
		return "none";
	}
	get counterIncrement() {
		return "none";
	}
	get counterSet() {
		return "none";
	}
}
