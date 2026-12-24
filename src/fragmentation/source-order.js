import { BREAK_TOKEN_INLINE } from "./tokens.js";
import { emptyInlineFollowsBreak } from "./inline-break.js";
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
 * finished subtrees and repeated content name no resume point, and one passed
 * on by a handler does only when nothing else continues.
 *
 * @param {BreakToken} token
 * @returns {BreakToken}
 */
function resumeToken(token) {
	let current = token;
	while (current.type !== BREAK_TOKEN_INLINE && !current.isBreakBefore) {
		const unfinished = current.childBreakTokens?.filter((child) => !child.isComplete && !child.isRepeated) ?? [];
		const next = unfinished.find((child) => child.continuesInFlow) ?? unfinished[0];
		if (!next) break;
		current = next;
	}
	return current;
}

/**
 * The child tokens that each continue a flow of their own. A flex line or
 * grid row token wraps its items' tokens under the container's own node, so
 * its children stand in for it.
 *
 * @param {BreakToken} token
 * @returns {BreakToken[]}
 */
function flowTokens(token) {
	const flows = [];
	for (const child of token.childBreakTokens ?? []) {
		if (child.isRepeated) continue;
		if (child.node === token.node) flows.push(...flowTokens(child));
		else flows.push(child);
	}
	return flows;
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
	 * Parallel flows (CSS Fragmentation 3 §2.1) each resume at their own
	 * point: the cells of a table row, the items of a flex line or grid row,
	 * and the content beside a box whose overflow continues. The boundary
	 * answers for a node by the flow that holds it, so a cell that finished
	 * is before the boundary even when a cell ahead of it in source order
	 * still continues.
	 *
	 * @param {BreakToken|null} breakToken
	 * @returns {SourceBoundary|null} Null for a null token.
	 * @throws {Error} when the token names a node outside the indexed source
	 */
	boundary(breakToken) {
		if (!breakToken) return null;
		const resolved = this.#resolve(resumeToken(breakToken));
		return new SourceBoundary(resolved.node, (node) => {
			const position = this.position(node);
			if (position === null) throw new Error("Node is outside the source order");
			return this.#startsAtOrAfter(breakToken, node, position);
		});
	}

	#resolve(token) {
		const resolved = token.type === BREAK_TOKEN_INLINE ? this.#inlineBoundary(token) : this.#blockBoundary(token);
		if (!resolved) throw new Error(`Break token for ${token.node?.debugName ?? "unknown node"} is outside the source order`);
		return resolved;
	}

	/**
	 * Whether `node` starts at or after the point where `token` resumes the
	 * flow that holds it. A child token speaks for the nodes in its own
	 * subtree; the rest of the box is ordered against the last child token,
	 * the one in-flow layout stopped at if it stopped. A table's children are
	 * ordered as it lays them out.
	 *
	 * @param {BreakToken} token
	 * @param {Node} node
	 * @param {number} position - `node`'s source position
	 * @returns {boolean}
	 */
	#startsAtOrAfter(token, node, position) {
		const flows = token.type === BREAK_TOKEN_INLINE || token.isBreakBefore ? [] : flowTokens(token);
		let last = null;
		// Children the box has not reached follow every child token.
		let stopped = !(token.hasSeenAllChildren || token.isAtBlockEnd);
		for (const child of flows) {
			const range = this.#range(child.node);
			if (!range) continue;
			// A node inserted after indexing sits half a step past its
			// predecessor, still short of the next subtree's first index. Past
			// the subtree's last index that is either its last child or its
			// next sibling, which belongs to this flow.
			const inside =
				position <= range.end || !range.container || range.container.contains(node);
			if (inside && position >= range.start && position < range.end + 1) {
				return !child.isComplete && this.#startsAtOrAfter(child, node, position);
			}
			if (!last || range.start > last.start) last = range;
			if (child.continuesInFlow) stopped = true;
		}
		if (last && token.node.isTable) {
			const { children } = token.node;
			const index = children.findIndex((child) => child.element?.contains(node));
			return index > children.indexOf(flows.at(-1).node) && stopped;
		}
		if (last) return position > last.end && stopped;

		const { position: at, inclusive, container } = this.#resolve(token);
		if (container && (container === node || container.contains(node))) return false;
		return inclusive ? position >= at : position > at;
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
		// Break between flex lines or grid rows: no item has a token, and the
		// container names the line it resumes at by its first item.
		const item = token.algorithmData?.resumeItem;
		const itemRange = item ? this.#range(item) : null;
		if (itemRange) {
			return { node: item.element, position: itemRange.start, inclusive: true, container: null };
		}
		if (token.hasSeenAllChildren || token.isAtBlockEnd) {
			return { node: token.node.element, position: range.end, inclusive: false, container: range.container };
		}
		return { node: token.node.element, position: range.start, inclusive: false, container: null };
	}

	// The resume item is the first that starts at or after the token's flat
	// offset, or the text item the offset splits. An empty inline occupies no
	// offset: `emptyInlineFollowsBreak` says which side of the break renders
	// it, and one left before the break moves the boundary past its subtree.
	#inlineBoundary(token) {
		const items = token.node.inlineItemsData?.items ?? [];
		const textContent = token.node.inlineItemsData?.textContent ?? "";
		const offset = token.textOffset;
		const openEnd = new Map();
		const emptyBefore = new Set();
		// Boundary after the subtree that closes last before the break. A
		// subtree whose position is unknown leaves the token unresolved.
		let closed = null;
		let hasClosed = false;
		for (let index = 0; index < items.length; index++) {
			const item = items[index];
			if (item.type === INLINE_OPEN_TAG) {
				openEnd.set(item.element, item.endOffset);
				if (item.startOffset < item.endOffset) {
					if (item.startOffset < offset) continue;
				} else if (!emptyInlineFollowsBreak(items, textContent, index, offset)) {
					if (item.startOffset >= offset) emptyBefore.add(item.element);
					continue;
				}
				return hasClosed ? closed : this.#atStart(item.element);
			}
			if (item.type === INLINE_CLOSE_TAG) {
				if (openEnd.get(item.element) < offset) continue;
				if (!hasClosed || emptyBefore.has(item.element)) {
					closed = this.#afterSubtree(item.element);
					hasClosed = true;
				}
				continue;
			}
			if (item.endOffset <= offset) continue;
			if (hasClosed) return closed;
			const node = item.domNode ?? item.element;
			if (item.startOffset >= offset) return this.#atStart(node);
			const position = this.position(node);
			return position === null ? null : { node, position, inclusive: false, container: null };
		}
		if (hasClosed) return closed;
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
	#node;
	#startsAtOrAfter;

	/**
	 * @param {Node|null} node - Source node the first unfinished flow resumes at or after
	 * @param {(node: Node) => boolean} startsAtOrAfter - Orders a node against
	 *   the resume point of the flow that holds it
	 */
	constructor(node, startsAtOrAfter) {
		this.#node = node;
		this.#startsAtOrAfter = startsAtOrAfter;
	}

	/**
	 * The source node the break token resumes at or after. Null for a box
	 * with no element of its own, such as an anonymous block. With parallel
	 * flows it is the resume point of the first unfinished one.
	 *
	 * @returns {Node|null}
	 */
	get node() {
		return this.#node;
	}

	/**
	 * Whether `node` starts at or after this boundary. Descendants of a box
	 * the boundary follows are before it; an ancestor of the resume point
	 * started before it. A node in a parallel flow is ordered against that
	 * flow's own resume point.
	 *
	 * @param {Node} node
	 * @returns {boolean}
	 * @throws {Error} when `node` is outside the indexed source
	 */
	isAtOrAfter(node) {
		return this.#startsAtOrAfter(node);
	}
}
