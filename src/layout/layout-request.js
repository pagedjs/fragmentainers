/** @import { EarlyBreak } from "../fragmentation/break-scoring.js" */
/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { BreakToken } from "../fragmentation/tokens.js" */
/** @import { LayoutNode } from "./layout-node-base.js" */

/**
 * Yielded from layout generators to the driver.
 * Represents a request to lay out a child node.
 *
 * @returns {LayoutRequest} Child layout request
 */
export class LayoutRequest {
	/**
	 * @param {LayoutNode} node - Child to lay out
	 * @param {ConstraintSpace} constraintSpace - Child constraint space
	 * @param {BreakToken|null} [breakToken] - Child continuation
	 * @param {EarlyBreak|null} [earlyBreakTarget] - Selected retry target
	 */
	constructor(node, constraintSpace, breakToken = null, earlyBreakTarget = null) {
		this.node = node;
		this.constraintSpace = constraintSpace;
		this.breakToken = breakToken;
		this.earlyBreakTarget = earlyBreakTarget;
	}
}
