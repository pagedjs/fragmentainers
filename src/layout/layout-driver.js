import { BlockContainerAlgorithm } from "../algorithms/block-container.js";
import { FlexAlgorithm } from "../algorithms/flex-container.js";
import { GridAlgorithm } from "../algorithms/grid-container.js";
import { InlineContentAlgorithm } from "../algorithms/inline-content.js";
import { MulticolAlgorithm } from "../algorithms/multicol-container.js";
import { TableRowAlgorithm } from "../algorithms/table-row.js";
import { ensureFlowContext } from "../fragmentation/flow-context.js";
import { LayoutResult } from "./layout-request.js";

/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { FlowContext } from "../fragmentation/flow-context.js" */
/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { BreakToken } from "../fragmentation/tokens.js" */
/** @import { NodeLayout, OfferedBox } from "../handlers/registry.js" */
/** @import { LayoutNode } from "./layout-node-base.js" */
/** @import { LayoutRequest } from "./layout-request.js" */

/**
 * Runs a layout algorithm and its child requests in depth-first order. Each
 * child of an array finishes before handlers see the next one.
 *
 * A root without a context gets a default FlowContext. Children without
 * a context inherit it from their parent.
 *
 * @param {InstanceType<ReturnType<typeof getLayoutAlgorithm>>} algorithm - Algorithm instance with a `*layout()` generator method
 * @returns {{fragment: Fragment|null, breakToken: BreakToken|null}} Completed layout result
 */
export function runLayoutGenerator(algorithm) {
	return runQueue(algorithm.layout(), placeChild, ensureFlowContext(algorithm.node));
}

/**
 * Run a `beforeLayout()`, `layoutNode()` or `afterLayout()` hook, answering
 * each box it yields with its measured fragment.
 *
 * @template T
 * @param {FlowContext} context
 * @param {Generator<LayoutRequest|LayoutRequest[], T, Fragment|Fragment[]>} hook
 * @returns {T}
 */
export function runHook(context, hook) {
	return runQueue(hook, measure, context);
}

/**
 * Pass a box to the `layoutNode()` hooks, and lay it out with `run` when none
 * of them does.
 *
 * @param {FlowContext} context
 * @param {OfferedBox} box
 * @param {(box: OfferedBox, constraintSpace: ConstraintSpace) => NodeLayout} run - The engine's own layout of the box.
 * @returns {NodeLayout}
 */
export function layoutWithHandlers(context, box, run) {
	const hook = context.handlers.layoutNode(box, run);
	return (hook && (typeof hook.next === "function" ? runHook(context, hook) : hook)) ?? run(box, box.constraintSpace);
}

function runQueue(generator, answer, context) {
	let step = generator.next();
	while (!step.done) {
		const work = step.value;
		let result;
		try {
			result = Array.isArray(work) ? work.map((request) => answer(context, request)) : answer(context, work);
		} catch (error) {
			step = generator.throw(error);
			continue;
		}
		step = generator.next(result);
	}
	return step.value;
}

function placeChild(context, request) {
	const { node } = request;
	if (!node.hasContext) node.context = context;
	const layout = request.isOffered
		? layoutWithHandlers(context, request, layOut)
		: layOut(request, request.constraintSpace);
	return new LayoutResult(request, layout);
}

/** The engine's own layout of a child, unless its container breaks before it. */
function layOut({ node, inputBreakToken, isPushed }, constraintSpace) {
	if (isPushed?.(constraintSpace)) return { isPushed: true };
	// A complete box is empty here, whatever its display.
	const Algorithm = inputBreakToken?.isComplete ? BlockContainerAlgorithm : getLayoutAlgorithm(node);
	const algorithm = new Algorithm(node, constraintSpace, inputBreakToken);
	const result = runQueue(algorithm.layout(), placeChild, node.context);
	if (result.fragment) result.fragment.fragmentainerBlockOffset = constraintSpace.blockOffsetInFragmentainer;
	return result;
}

function measure(context, { node, constraintSpace, breakToken }) {
	if (!node.hasContext) node.context = context;
	const { pushedFloats, removedFloats } = node.context;
	node.context.pushedFloats = new Set();
	node.context.removedFloats = new Set();
	try {
		return node.context.handlers.measure(() => layoutNode(node, constraintSpace, breakToken)).fragment;
	} finally {
		node.context.pushedFloats = pushedFloats;
		node.context.removedFloats = removedFloats;
	}
}

/**
 * Lay out one node to completion.
 *
 * @param {LayoutNode} node
 * @param {ConstraintSpace} constraintSpace
 * @param {BreakToken|null} [breakToken] - Token to resume from
 * @returns {{ fragment: Fragment, breakToken: BreakToken|null }}
 */
export function layoutNode(node, constraintSpace, breakToken = null) {
	const Algorithm = breakToken?.isComplete ? BlockContainerAlgorithm : getLayoutAlgorithm(node);
	return runLayoutGenerator(new Algorithm(node, constraintSpace, breakToken));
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
