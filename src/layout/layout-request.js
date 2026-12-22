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

/**
 * Yielded before the request for a child that handlers can lay out. The driver
 * answers with a `NodeLayout`, or null when every handler left the child alone.
 *
 * @returns {LayoutOffer} Child layout offer
 */
export class LayoutOffer extends LayoutRequest {
	/**
	 * @param {LayoutNode} node - Child to lay out
	 * @param {ConstraintSpace} constraintSpace - Child constraint space
	 * @param {BreakToken|null} breakToken - Child continuation
	 * @param {EarlyBreak|null} earlyBreakTarget - Selected retry target
	 * @param {(constraintSpace: ConstraintSpace) => boolean} [isPushed] - Whether the container breaks before the child.
	 */
	constructor(node, constraintSpace, breakToken, earlyBreakTarget, isPushed = () => false) {
		super(node, constraintSpace, breakToken, earlyBreakTarget);
		this.isPushed = isPushed;
	}
}

/**
 * Lay out an item of a flex line, grid row or table row.
 *
 * @param {LayoutNode} item
 * @param {ConstraintSpace} constraintSpace
 * @param {BreakToken|null} breakToken - The item's token from the line or row
 * @param {EarlyBreak|null} earlyBreakTarget
 * @returns {Generator<LayoutRequest, import("../handlers/registry.js").NodeLayout>}
 */
export function* layoutItem(item, constraintSpace, breakToken, earlyBreakTarget) {
	const started = breakToken?.isBreakBefore ? null : breakToken;
	const offered = breakToken?.isDeferred ? breakToken : started;
	return (yield new LayoutOffer(item, constraintSpace, offered, earlyBreakTarget)) ??
		(yield new LayoutRequest(item, constraintSpace, started, earlyBreakTarget));
}
