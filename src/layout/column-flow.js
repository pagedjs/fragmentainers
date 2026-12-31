import { LayoutNode } from "./layout-node-base.js";

/**
 * Wraps a multicol container's children so they use block layout inside
 * each column without dispatching to multicol layout again.
 *
 * @returns {ColumnFlow} Content flowing through the columns
 */
export class ColumnFlow extends LayoutNode {
	#container;

	/**
	 * @param {LayoutNode} container - Container whose children flow through the columns
	 */
	constructor(container) {
		super();
		this.#container = container;
		this.adoptContextFrom(container);
	}

	get children() {
		return this.#container.children;
	}

	// The column flow has no box of its own, so its children sit inside the container's edges.
	get edges() {
		return this.#container.edges;
	}

	get isColumnFlow() {
		return true;
	}

	get debugName() {
		return `[column-flow:${this.#container.debugName}]`;
	}

	computedBlockSize() {
		return 0;
	}
}
