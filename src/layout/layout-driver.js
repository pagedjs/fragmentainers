import { BlockContainerAlgorithm } from "../algorithms/block-container.js";
import { FlexAlgorithm } from "../algorithms/flex-container.js";
import { GridAlgorithm } from "../algorithms/grid-container.js";
import { InlineContentAlgorithm } from "../algorithms/inline-content.js";
import { MulticolAlgorithm } from "../algorithms/multicol-container.js";
import { TableRowAlgorithm } from "../algorithms/table-row.js";
import { ensureFlowContext } from "../fragmentation/flow-context.js";
import { LayoutOffer } from "./layout-request.js";

/** @import { EarlyBreak } from "../fragmentation/break-scoring.js" */
/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { BreakToken } from "../fragmentation/tokens.js" */
/** @import { LayoutNode } from "./layout-node-base.js" */

/**
 * Runs a layout algorithm to completion, recursively fulfilling
 * any child LayoutRequests it yields.
 *
 * The root node gets a default FlowContext if its creator set none
 * (direct callers without a Fragmenter). Children normally inherit
 * context at construction; as a fallback for nodes built another way
 * (e.g. duck-typed test nodes), each dispatched child inherits its
 * parent's context here.
 *
 * @param {InstanceType<ReturnType<typeof getLayoutAlgorithm>>} algorithm - Algorithm instance with a `*layout()` generator method
 * @returns {{fragment: Fragment|null, breakToken: BreakToken|null, earlyBreak?: EarlyBreak}} Completed layout result
 */
export function runLayoutGenerator(algorithm) {
	ensureFlowContext(algorithm.node);
	return runGenerator(algorithm);
}

function runGenerator(algorithm) {
	const gen = algorithm.layout();
	let genResult = gen.next();

	while (!genResult.done) {
		const request = genResult.value;

		if (!request.node.hasContext) request.node.context = algorithm.node.context;
		const childResult = request instanceof LayoutOffer
			? algorithm.node.context.handlers.layoutNode(request, runOffer)
			: runRequest(request, request.constraintSpace, request.breakToken);

		if (childResult?.earlyBreak) return childResult;

		genResult = gen.next(childResult);
	}

	return genResult.value;
}

function runRequest({ node, earlyBreakTarget }, constraintSpace, breakToken) {
	// A complete box is empty here, whatever its display.
	const Algorithm = breakToken?.isComplete ? BlockContainerAlgorithm : getLayoutAlgorithm(node);
	return runGenerator(new Algorithm(node, constraintSpace, breakToken, earlyBreakTarget));
}

/** The engine's own layout of an offered child, once a handler asks for it. */
function runOffer(offer, constraintSpace) {
	if (offer.isPushed(constraintSpace)) return { isPushed: true };
	const { breakToken } = offer;
	return runRequest(offer, constraintSpace, breakToken?.isBreakBefore ? null : breakToken);
}

/**
 * Lay out one node to completion, taking the earlier break its first pass
 * asks for.
 *
 * @param {LayoutNode} node
 * @param {ConstraintSpace} constraintSpace
 * @param {BreakToken|null} [breakToken] - Token to resume from
 * @returns {{ fragment: Fragment, breakToken: BreakToken|null }}
 */
export function layoutNode(node, constraintSpace, breakToken = null) {
	const Algorithm = getLayoutAlgorithm(node);
	const result = runLayoutGenerator(new Algorithm(node, constraintSpace, breakToken));
	if (!result.earlyBreak) return result;
	return runLayoutGenerator(new Algorithm(node, constraintSpace, breakToken, result.earlyBreak));
}

/**
 * Select the first matching algorithm in this order: multicol, flex,
 * grid, inline, table row, then block container. An orthogonal flow root
 * goes to the block container whatever its display, which places it as
 * monolithic.
 *
 * @param {LayoutNode} node - Node to dispatch
 * @returns {typeof BlockContainerAlgorithm|typeof FlexAlgorithm|typeof GridAlgorithm|typeof InlineContentAlgorithm|typeof MulticolAlgorithm|typeof TableRowAlgorithm} Layout algorithm class
 */
export function getLayoutAlgorithm(node) {
	if (node.hasOrthogonalFlow) return BlockContainerAlgorithm;
	if (node.isMulticolContainer) return MulticolAlgorithm;
	if (node.isFlexContainer) return FlexAlgorithm;
	if (node.isGridContainer) return GridAlgorithm;
	if (node.isInlineNode) return InlineContentAlgorithm;
	if (node.isTableRow) return TableRowAlgorithm;
	return BlockContainerAlgorithm;
}
