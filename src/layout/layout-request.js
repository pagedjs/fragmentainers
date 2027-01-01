import { ConstraintSpace } from "../fragmentation/constraint-space.js";

/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { BreakToken } from "../fragmentation/tokens.js" */
/** @import { NodeLayout } from "../handlers/registry.js" */
/** @import { LayoutNode } from "./layout-node-base.js" */

/**
 * A box to lay out, yielded to the layout driver. Several yielded in an array
 * are answered in order, with an array of their answers.
 */
export class LayoutRequest {
	/**
	 * @param {LayoutNode} node
	 * @param {ConstraintSpace|ConstructorParameters<typeof ConstraintSpace>[0]} constraintSpace
	 * @param {BreakToken|null} [breakToken] - Where the node resumes. For a request
	 *   a layout algorithm yields, one with `isBreakBefore` starts the node.
	 * @param {object} [options] - Used for a request a layout algorithm yields.
	 * @param {((constraintSpace: ConstraintSpace) => boolean)|null} [options.isPushed] -
	 *   Whether the container breaks before the node in a space. Asked before the
	 *   engine lays the node out, with the space a handler chose if one did.
	 * @param {boolean} [options.isOffered] - Whether handlers are passed the node in `layoutNode()`.
	 */
	constructor(node, constraintSpace, breakToken = null, { isPushed = null, isOffered = true } = {}) {
		this.node = node;
		this.constraintSpace = constraintSpace instanceof ConstraintSpace
			? constraintSpace
			: new ConstraintSpace(constraintSpace);
		this.breakToken = breakToken;
		/** @type {BreakToken|null} The token the node resumes from: null for one that starts here. */
		this.inputBreakToken = breakToken?.isBreakBefore ? null : breakToken;
		this.isPushed = isPushed;
		this.isOffered = isOffered;
		/**
		 * For a request from a hook, what the handlers are passed: the node and
		 * everything in it, only what is in it, or nothing.
		 * @type {"node"|"content"|null}
		 */
		this.handlerScope = null;
		/** Whether a hook asks for the intrinsic sizes of the node in place of a fragment. */
		this.isIntrinsic = false;
		/** @type {LayoutNode|null} The node whose `layoutNode()` asked for this child. */
		this.container = null;
	}
}

/**
 * What a layout algorithm receives for a child it yielded.
 */
export class LayoutResult {
	/**
	 * @param {LayoutRequest} request
	 * @param {NodeLayout} layout - How the engine or a handler laid the child out.
	 */
	constructor(request, { fragment = null, breakToken = null, breakScore, isPushed = false }) {
		/** @type {Fragment|null} Null for a child a handler removed or moved on, and for one the container breaks before. */
		this.fragment = fragment;
		/** @type {BreakToken|null} */
		this.breakToken = breakToken;
		/** @type {number|undefined} */
		this.breakScore = breakScore;
		/** @type {boolean} Whether the container breaks before the child. */
		this.isPushed = isPushed;
		/** @type {ConstraintSpace} The space of the request, whichever space a handler laid the child out in. */
		this.constraintSpace = request.constraintSpace;
		/** @type {BreakToken|null} */
		this.inputBreakToken = request.inputBreakToken;
	}
}
