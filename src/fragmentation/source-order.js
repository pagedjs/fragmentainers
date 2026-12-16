import { BREAK_TOKEN_INLINE } from "./tokens.js";
import { INLINE_CLOSE_TAG, INLINE_OPEN_TAG } from "../measurement/collect-inlines.js";

/** @import { BreakToken } from "./tokens.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

/**
 * The node before `node` in tree order: the previous sibling's deepest last
 * descendant, or the parent. Works on detached subtrees.
 *
 * @param {Node} node
 * @returns {Node|null}
 */
function previousInTreeOrder(node) {
	let previous = node.previousSibling;
	if (!previous) return node.parentNode;
	while (previous.lastChild) previous = previous.lastChild;
	return previous;
}

/**
 * Follow a block token to the token where in-flow layout resumes. Tokens for
 * finished subtrees and repeated content name no resume point.
 *
 * @param {BreakToken} token
 * @returns {BreakToken}
 */
function resumeToken(token) {
	let current = token;
	while (current.type !== BREAK_TOKEN_INLINE && !current.isBreakBefore) {
		const next = current.childBreakTokens?.find((child) => !child.isComplete && !child.isRepeated);
		if (!next) break;
		current = next;
	}
	return current;
}

/**
 * Document order of the flow's source nodes, indexed before measurement
 * segments the content. Segmentation detaches later segments, which makes
 * `compareDocumentPosition` implementation-defined across them; the index
 * keeps comparisons valid whatever is connected.
 *
 * A node inserted after indexing, such as a `<frag-pseudo>` from
 * measurement, takes the position just after the indexed node that precedes
 * it in tree order.
 *
 * @returns {SourceOrder} Source order index
 */
export class SourceOrder {
	/** @type {WeakMap<Node, number>} */
	#start = new WeakMap();
	/** @type {WeakMap<Node, number>} Index of each node's last descendant. */
	#end = new WeakMap();
	#count = 0;

	/**
	 * @param {Iterable<Node>} nodes - Top-level source nodes, in order.
	 */
	constructor(nodes) {
		for (const node of nodes) this.#visit(node);
	}

	#visit(node) {
		this.#start.set(node, this.#count++);
		for (let child = node.firstChild; child; child = child.nextSibling) this.#visit(child);
		this.#end.set(node, this.#count - 1);
	}

	/**
	 * Position of a node in source order. An unindexed node sits half a step
	 * after the nearest indexed node preceding it.
	 *
	 * @param {Node} node
	 * @returns {number|null} Null when no indexed node precedes it.
	 */
	position(node) {
		const own = this.#start.get(node);
		if (own !== undefined) return own;
		for (let current = previousInTreeOrder(node); current; current = previousInTreeOrder(current)) {
			const index = this.#start.get(current);
			if (index !== undefined) return index + 0.5;
		}
		return null;
	}

	/**
	 * Position of the last node in `node`'s subtree.
	 *
	 * @param {Node} node
	 * @returns {number|null}
	 */
	#endPosition(node) {
		const own = this.#end.get(node);
		if (own !== undefined) return own;
		let last = node;
		while (last.lastChild) last = last.lastChild;
		return this.position(last);
	}

	/**
	 * Source extent of a layout node: its element, the inline items of an
	 * anonymous block, or the span of its children.
	 *
	 * @param {LayoutNode} node
	 * @returns {{ start: number, end: number, container: Node|null }|null}
	 */
	#range(node) {
		const element = node.element;
		const start = element ? this.position(element) : null;
		if (start !== null) return { start, end: this.#endPosition(element), container: element };

		const items = node.isInlineFormattingContext && !element ? node.inlineItemsData?.items : null;
		if (items?.length) {
			const first = items[0].domNode ?? items[0].element;
			const last = items.at(-1).domNode ?? items.at(-1).element;
			const from = this.position(first);
			const to = this.#endPosition(last);
			if (from !== null && to !== null) return { start: from, end: to, container: null };
		}

		const children = node.children ?? [];
		if (children.length === 0) return null;
		const first = this.#range(children[0]);
		const last = this.#range(children.at(-1));
		if (!first || !last) return null;
		return { start: first.start, end: last.end, container: element };
	}

	/**
	 * The source position where layout resumes after a break token.
	 *
	 * @param {BreakToken|null} breakToken
	 * @returns {SourceBoundary|null} Null for a null token.
	 * @throws {Error} when the token names a node outside the indexed source
	 */
	boundary(breakToken) {
		if (!breakToken) return null;
		const token = resumeToken(breakToken);
		const resolved = token.type === BREAK_TOKEN_INLINE ? this.#inlineBoundary(token) : this.#blockBoundary(token);
		if (!resolved) throw new Error(`Break token for ${token.node?.debugName ?? "unknown node"} is outside the source order`);
		return new SourceBoundary(this, resolved);
	}

	// Break before: the box starts at the boundary. Otherwise a box whose
	// children are all laid out is complete, and one that continues its own
	// extent resumes inside itself.
	#blockBoundary(token) {
		const range = this.#range(token.node);
		if (!range) return null;
		if (token.isBreakBefore) {
			return { node: token.node.element, position: range.start, inclusive: true, container: null };
		}
		if (token.hasSeenAllChildren || token.isAtBlockEnd) {
			return { node: token.node.element, position: range.end, inclusive: false, container: range.container };
		}
		return { node: token.node.element, position: range.start, inclusive: false, container: null };
	}

	// The resume item is the first that starts at or after the token's flat
	// offset, or the text item the offset splits.
	#inlineBoundary(token) {
		const items = token.node.inlineItemsData?.items ?? [];
		const offset = token.textOffset;
		const openEnd = new Map();
		for (const item of items) {
			if (item.type === INLINE_OPEN_TAG) {
				openEnd.set(item.element, item.endOffset);
				if (item.startOffset >= offset) return this.#atStart(item.element);
				continue;
			}
			if (item.type === INLINE_CLOSE_TAG) {
				if (openEnd.get(item.element) >= offset) return this.#afterSubtree(item.element);
				continue;
			}
			if (item.endOffset <= offset) continue;
			const node = item.domNode ?? item.element;
			if (item.startOffset >= offset) return this.#atStart(node);
			const position = this.position(node);
			return position === null ? null : { node, position, inclusive: false, container: null };
		}
		const last = items.at(-1);
		return last ? this.#afterSubtree(last.domNode ?? last.element) : null;
	}

	#atStart(node) {
		const position = this.position(node);
		return position === null ? null : { node, position, inclusive: true, container: null };
	}

	#afterSubtree(node) {
		const position = this.#endPosition(node);
		return position === null ? null : { node, position, inclusive: false, container: node };
	}
}

/**
 * A resume point in source order, as named by a break token.
 *
 * @returns {SourceBoundary} Source boundary
 */
export class SourceBoundary {
	#order;
	#node;
	#position;
	#inclusive;
	#container;

	/**
	 * @param {SourceOrder} order
	 * @param {{ node: Node|null, position: number, inclusive: boolean, container: Node|null }} resolved
	 */
	constructor(order, { node, position, inclusive, container }) {
		this.#order = order;
		this.#node = node;
		this.#position = position;
		this.#inclusive = inclusive;
		this.#container = container;
	}

	/**
	 * The source node the break token resumes at or after. Null for a box
	 * with no element of its own, such as an anonymous block.
	 *
	 * @returns {Node|null}
	 */
	get node() {
		return this.#node;
	}

	/**
	 * Whether `node` starts at or after this boundary. Descendants of a box
	 * the boundary follows are before it; an ancestor of the resume point
	 * started before it.
	 *
	 * @param {Node} node
	 * @returns {boolean}
	 * @throws {Error} when `node` is outside the indexed source
	 */
	isAtOrAfter(node) {
		if (this.#container && (this.#container === node || this.#container.contains(node))) return false;
		const position = this.#order.position(node);
		if (position === null) throw new Error("Node is outside the source order");
		return this.#inclusive ? position >= this.#position : position > this.#position;
	}
}
