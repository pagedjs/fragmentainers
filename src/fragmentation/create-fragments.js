import { Fragmenter } from "./fragmenter.js";

/** @import { LayoutNode } from "../layout/layout-node-base.js" */
/** @import { ConstraintSpace } from "./constraint-space.js" */
/** @import { Fragment } from "./fragment.js" */

/**
 * Fragment a pre-built layout tree and return its Fragments.
 *
 * Skips DOM measurement and composition. Without a continuation the result
 * is a `Fragment[]`. Passing a continuation also returns the outgoing
 * position for the next flow.
 *
 * @param {LayoutNode} rootNode
 * @param {ConstraintSpace | { resolve: Function }} constraintSpaceOrResolver
 * @param {{ fragmentainerIndex: number, blockOffset: number }|null} [continuation] -
 *   Resume point from a previous run. When given, the return value carries
 *   the outgoing continuation alongside the fragments.
 * @returns {Fragment[] | { fragments: Fragment[], continuation: { fragmentainerIndex: number, blockOffset: number } }}
 */
export function createFragments(rootNode, constraintSpaceOrResolver, continuation = null) {
	const options =
		typeof constraintSpaceOrResolver?.resolve === "function"
			? { resolver: constraintSpaceOrResolver }
			: { constraintSpace: constraintSpaceOrResolver };
	if (continuation) options.continuation = continuation;

	const fragmenter = new Fragmenter(rootNode, options);
	const flow = fragmenter.flow();
	const { fragments } = flow;

	if (continuation !== null) {
		return { fragments, continuation: flow.continuation };
	}
	return fragments;
}
