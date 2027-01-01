import { collectInlineItems } from "../measurement/collect-inlines.js";
import {
	getLineHeight,
	getSharedMeasurer,
	measureItemLines,
	measurementRange,
} from "../measurement/line-box.js";
import { LayoutNode } from "./layout-node-base.js";
import { boxValue } from "../measurement/box-tree.js";
import { HORIZONTAL_AXES } from "./flow-axes.js";
import { INLINE_OPEN_TAG, INLINE_TEXT } from "../measurement/collect-inlines.js";

/** @import { ElementLayoutNode } from "./element-layout-node.js" */

/**
 * Anonymous block box wrapping consecutive inline content in a mixed-content
 * block container (CSS 2.1 §9.2.1.1). Extends `LayoutNode` — only the
 * non-default getters (debugName, inline-FC plumbing, measurer/contentRect)
 * are overridden here; everything else inherits neutral defaults.
 *
 * @returns {AnonymousBlockBox} Anonymous inline-content wrapper
 */
export class AnonymousBlockBox extends LayoutNode {
	#parentElement;
	#childNodes;
	#inlineItemsData = null;
	/** @type {{ epoch: number, lineHeight: number|null, lines: import("../measurement/line-box.js").MeasuredLines|null, contentRect: DOMRect|null }|null} */
	#box = null;

	#parentNode;
	/** Text offset the measured content starts at. */
	#measuredFrom = 0;

	/**
	 * @param {Element} parentElement - the block container establishing the IFC
	 * @param {Node[]} childNodes - the inline-level content
	 * @param {ElementLayoutNode|null} [parentNode] - the
	 *   container's layout node; its cached style snapshot supplies the
	 *   line-breaking properties after the element leaves the document
	 */
	constructor(parentElement, childNodes, parentNode = null) {
		super();
		this.#parentElement = parentElement;
		this.#childNodes = childNodes;
		this.#parentNode = parentNode;
	}

	/** @param {Element} element */
	set parentElement(element) {
		this.#parentElement = element;
	}

	get debugName() {
		return "[anon]";
	}

	get isInlineNode() {
		return true;
	}

	get isInlineFormattingContext() {
		return true;
	}

	// Line-breaking properties apply to the block container that establishes
	// the inline formatting context (CSS Fragmentation §3.3, CSS Text §3);
	// the anonymous box reads them from that element.

	get orphans() {
		return this.#parentNode?.orphans ?? this.#parentIntegerProperty("orphans");
	}

	get widows() {
		return this.#parentNode?.widows ?? this.#parentIntegerProperty("widows");
	}

	get whiteSpace() {
		return (
			this.#parentNode?.whiteSpace ?? (getComputedStyle(this.#parentElement).whiteSpace || "normal")
		);
	}

	#parentIntegerProperty(name) {
		const v = parseInt(getComputedStyle(this.#parentElement)[name], 10);
		return Number.isNaN(v) ? 2 : v;
	}

	/** @returns {ReturnType<typeof collectInlineItems>} */
	get inlineItemsData() {
		if (!this.#inlineItemsData) {
			this.#inlineItemsData = collectInlineItems(this.#childNodes);
		}
		return this.#inlineItemsData;
	}

	/**
	 * The items still in the measured layout. A text item cut short starts at
	 * its first remaining character, so offsets into its node stay relative to
	 * `startOffset`.
	 *
	 * @returns {object[]}
	 */
	get measuredItems() {
		const { items } = this.inlineItemsData;
		const from = this.#measuredFrom;
		if (from === 0) return items;
		// Close tags have no offsets, and all of them stay.
		return items
			.filter((item) => !(item.endOffset <= from))
			.map((item) => (item.type === INLINE_TEXT && item.startOffset < from ? { ...item, startOffset: from } : item));
	}

	/** @returns {Node[]} The inline-level content, in the measured layout or not */
	get childNodes() {
		return this.#childNodes;
	}

	/**
	 * Take the content before a text offset out of the measured layout. The
	 * items and their text stay whole.
	 *
	 * @param {number} textOffset - Offset into `inlineItemsData.textContent`
	 * @returns {(() => void)|null} Puts the content back
	 */
	removeBefore(textOffset) {
		const previous = this.#measuredFrom;
		const item = this.measuredItems.find(({ type, endOffset }) => type !== INLINE_OPEN_TAG && endOffset > textOffset);
		if (!item || textOffset <= previous) return null;
		const range = measurementRange();
		range.setStartBefore(this.#measuredNodes[0]);
		if (item.type === INLINE_TEXT) range.setEnd(item.domNode, textOffset - item.startOffset);
		else range.setEndBefore(item.element ?? item.domNode);
		const split = this.inlineItemsData.items.filter(
			({ type, startOffset, endOffset }) => type === INLINE_OPEN_TAG && startOffset < textOffset && endOffset > textOffset,
		);
		const restore = removeRange(range);
		for (const { element } of split) element.setAttribute("data-resumed", "");
		this.#measuredFrom = textOffset;
		return () => {
			restore();
			for (const { element } of split) element.removeAttribute("data-resumed");
			this.#measuredFrom = previous;
		};
	}

	get #measuredNodes() {
		return this.#measuredFrom > 0 ? this.#childNodes.filter((node) => node.isConnected) : this.#childNodes;
	}

	/** @returns {number} */
	get lineHeight() {
		// Composition uses the last measured strut after the segment detaches.
		if (this.#box?.lineHeight != null && !this.#parentElement.isConnected) {
			return this.#box.lineHeight;
		}
		const box = this.#currentBox();
		box.lineHeight ??=
			this.#parentNode?.lineHeight ?? getLineHeight(this.#parentElement, this.#axes);
		return box.lineHeight;
	}

	get #axes() {
		return this.hasContext ? this.context.axes : HORIZONTAL_AXES;
	}

	get measurer() {
		return getSharedMeasurer(this.#axes);
	}

	/**
	 * Bounding rect of the anonymous block's inline content, measured with a
	 * Range across the child nodes. The rect is in physical coordinates, so
	 * callers convert it with the flow's axes.
	 *
	 * @returns {DOMRectReadOnly|{top: number, right: number, bottom: number, left: number, width: number, height: number}}
	 */
	get contentRect() {
		const nodes = this.#measuredNodes;
		if (nodes.length === 0) return { top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 };
		const sizes = (rect) => [this.#axes.blockSize(rect), this.#axes.inlineSize(rect)];
		return boxValue(this, this.#currentBox(), "contentRect", () => this.#readContentRect(), sizes);
	}

	#readContentRect() {
		const nodes = this.#measuredNodes;
		const range = measurementRange();
		range.setStartBefore(nodes[0]);
		range.setEndAfter(nodes[nodes.length - 1]);
		return range.getBoundingClientRect();
	}

	/**
	 * Content-box extent of the box that holds this anonymous block's line
	 * boxes, or null when it is not this element's whole content box.
	 *
	 * Line boxes tile their containing block's content box, so when the
	 * anonymous block is the container's only child its content box is exactly
	 * the extent of these lines — the one measurement that sizes a line box
	 * taller than `line-height` without re-deriving the browser's baseline
	 * alignment. A container with block-level children as well splits its
	 * content box across several anonymous blocks, and none of them owns it.
	 *
	 * The value is a claim, not a guarantee: a specified block-size or a
	 * stretched box makes the content box larger than its lines. Callers check
	 * it against the line geometry (see computeLineExtents).
	 */
	get contentBoxExtent() {
		if (!this.#parentNode?.isInlineFormattingContext) return null;
		const parent = this.#parentNode;
		// Stretched over its rows, a spanning cell would pass for one tall line.
		if (parent.isTableCell && (parent.element.rowSpan ?? 1) !== 1) return null;
		const insets =
			parent.borderBlockStart +
			parent.paddingBlockStart +
			parent.borderBlockEnd +
			parent.paddingBlockEnd;
		const extent = parent.blockSize - insets;
		return extent > 0 ? extent : null;
	}

	measureLines() {
		const read = () => this.#readLines();
		// Relative to the first line: scrolling or content inserted above the
		// source moves every line without changing the box tree.
		const flat = (lines) => [
			lines.count,
			...lines.blockStarts.map((start) => start - lines.blockStarts[0]),
			...lines.inkBlockStarts.map((start) => start - lines.blockStarts[0]),
			...lines.inkBlockSizes,
		];
		return boxValue(this, this.#currentBox(), "lines", read, flat);
	}

	/**
	 * Live ink start of each line. Scrolling can move the cached positions
	 * relative to the viewport.
	 *
	 * @returns {number[]}
	 */
	lineBlockStarts() {
		return this.#liveLines().inkBlockStarts;
	}

	/**
	 * Live boundaries of the lines, for comparison with a glyph or atomic inline.
	 *
	 * @returns {number[]}
	 */
	lineBoundaries() {
		return this.#liveLines().boundaries;
	}

	#liveLines() {
		return this.hasContext ? this.#readLines() : this.measureLines();
	}

	#readLines() {
		const { textContent } = this.inlineItemsData;
		return measureItemLines(this.measuredItems, textContent, this.#axes, getComputedStyle(this.#parentElement).direction);
	}

	#currentBox() {
		const epoch = this.hasContext ? this.context.layoutEpoch : -1;
		if (epoch < 0 || this.#box?.epoch !== epoch) {
			this.#box = { epoch, lineHeight: null, lines: null, contentRect: null };
		}
		return this.#box;
	}
}

/**
 * Take a range out of the document while preserving the identity of every node
 * left in place, including those the range ends inside.
 *
 * @param {Range} range - Starts at a child boundary of an ancestor of its end
 * @returns {() => void} Restores the removed content
 */
function removeRange(range) {
	const { startContainer: parent, endContainer } = range;
	// The nodes the range ends inside, outermost first. The extracted fragment
	// holds a copy of each as the last child of the one before.
	const split = [];
	for (let node = endContainer; node !== parent; node = node.parentNode) split.unshift(node);
	const following = split.length > 0 ? null : parent.childNodes[range.endOffset] ?? null;
	const removed = range.extractContents();

	return () => {
		let from = removed;
		let into = parent;
		for (const node of split) {
			const copy = from.lastChild;
			copy.remove();
			into.insertBefore(fragmentOf(from), node);
			if (node.nodeType === Node.TEXT_NODE) {
				node.insertData(0, copy.data);
				return;
			}
			from = copy;
			into = node;
		}
		into.insertBefore(fragmentOf(from), split.length > 0 ? into.firstChild : following);
	};
}

function fragmentOf(parent) {
	const fragment = document.createDocumentFragment();
	fragment.append(...parent.childNodes);
	return fragment;
}
