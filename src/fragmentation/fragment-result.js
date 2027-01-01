/** @import { LayoutNode } from "../layout/layout-node-base.js" */
/** @import { Fragment } from "./fragment.js" */
/** @import { BreakToken } from "./tokens.js" */

/**
 * @typedef {object} FragmentResultOptions
 * @property {number} [autoBlockSize] - Block size of the content with the border and
 *   padding. The CSS block size of the node and the limits on it apply.
 * @property {number} [blockSize] - Border-box block size to use as it is.
 * @property {number} [inlineSize] - Border-box inline size. Defaults to the node's own.
 * @property {Fragment[]} [childFragments] - In paint order.
 * @property {Fragment["multicolData"]} [multicolData] - Set when `childFragments` are columns.
 * @property {unknown} [data] - Passed to the handler that measured the node.
 * @property {BreakToken|{ childBreakTokens?: BreakToken[], data?: unknown }|null} [breakToken] -
 *   Set when the rest of the node is on the next fragmentainer.
 */

/**
 * What `layoutNode()` returns for a node it lays out itself, as in CSS Layout
 * API §6.2. Returning the options alone does the same.
 */
export class FragmentResult {
	/**
	 * @param {LayoutNode} node
	 * @param {FragmentResultOptions} [options]
	 * @param {BreakToken|null} [inputBreakToken] - The `breakToken` the hook received.
	 */
	constructor(node, options = {}, inputBreakToken = null) {
		const { autoBlockSize = 0, childFragments = [], multicolData = null, data = null, breakToken = null } = options;
		this.node = node;
		this.childFragments = childFragments;
		this.multicolData = multicolData;
		this.data = data;
		this.breakToken = breakToken;
		this.inputBreakToken = inputBreakToken;
		this.hasInlineSize = options.inlineSize !== undefined;
		/** @type {number} */
		this.inlineSize = options.inlineSize ?? node.inlineSize;
		/** @type {number} */
		this.blockSize = options.blockSize ?? this.#resolveBlockSize(autoBlockSize);
	}

	// CSS Fragmentation §5.3: the fragments of a box share its block size.
	#resolveBlockSize(autoBlockSize) {
		const { specified, min, max } = this.node.resolvedBlockSizeLimits();
		const consumed = this.inputBreakToken?.consumedBlockSize ?? 0;
		const cap = specified === null ? Math.max(min, max) : Math.max(min, Math.min(specified, max));
		const most = cap - consumed;
		if (this.breakToken) return Math.max(0, Math.min(autoBlockSize, most));
		return Math.max(0, min - consumed, Math.min(specified === null ? autoBlockSize : Infinity, most));
	}
}
