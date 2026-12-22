import { LayoutNode } from "./layout-node-base.js";

/**
 * Anonymous flow thread node (Chromium pattern). Wraps a multicol or
 * column-direction flex container's children so that `getLayoutAlgorithm`
 * dispatches to `BlockContainerAlgorithm` instead of recursing back into the
 * wrapping algorithm.
 *
 * All classification flags stay at the `LayoutNode` defaults (falsy), which
 * is what routes dispatch to block layout. Only `children`, `debugName`,
 * and `computedBlockSize` need overrides.
 *
 * @returns {FlowThreadNode} Anonymous flow-thread node
 */
export class FlowThreadNode extends LayoutNode {
	#node;

	/**
	 * @param {LayoutNode} node - Container whose children form the thread
	 */
	constructor(node) {
		super();
		this.#node = node;
		this.adoptContextFrom(node);
	}

	get children() {
		return this.#node.children;
	}

	// The thread has no box, so its children sit inside the container's edges.
	get edges() {
		return this.#node.edges;
	}

	get isFlowThread() {
		return true;
	}

	// Flex items establish independent formatting contexts: their margins do
	// not collapse with each other (CSS Flexbox §3).
	get collapsesChildMargins() {
		return !this.#node.isFlexContainer;
	}

	// Column flex: the row gap separates items stacked in the block direction.
	get childGapBlock() {
		return this.#node.isFlexContainer ? (this.#node.rowGap ?? 0) : 0;
	}

	get debugName() {
		return `[flow-thread:${this.#node.debugName}]`;
	}

	computedBlockSize() {
		return 0;
	}
}
