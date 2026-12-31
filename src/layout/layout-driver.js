import { BlockContainerAlgorithm } from "../algorithms/block-container.js";
import { FlexAlgorithm } from "../algorithms/flex-container.js";
import { GridAlgorithm } from "../algorithms/grid-container.js";
import { InlineContentAlgorithm } from "../algorithms/inline-content.js";
import { MulticolAlgorithm } from "../algorithms/multicol-container.js";
import { TableRowAlgorithm } from "../algorithms/table-row.js";
import { ensureFlowContext } from "../fragmentation/flow-context.js";
import { ConstraintSpace, FRAGMENTATION_NONE } from "../fragmentation/constraint-space.js";
import { cssInlineSize } from "./layout-helpers.js";
import { LayoutRequest, LayoutResult } from "./layout-request.js";

/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { FlowContext } from "../fragmentation/flow-context.js" */
/** @import { BreakToken } from "../fragmentation/tokens.js" */
/** @import { NodeLayout, OfferedBox } from "../handlers/registry.js" */
/** @import { LayoutNode } from "./layout-node-base.js" */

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
	return runQueue(algorithm.layout(), placeChildren, ensureFlowContext(algorithm.node));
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
			result = Array.isArray(work) ? answer(context, work) : answer(context, [work])[0];
		} catch (error) {
			step = generator.throw(error);
			continue;
		}
		step = generator.next(result);
	}
	return step.value;
}

function placeChildren(context, requests) {
	return requests.map((request) => placeChild(context, request));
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
function layOut(box, constraintSpace) {
	if (constraintSpace.fixedInlineSize === null) return layOutIn(box, constraintSpace);
	return withInlineSizes([{ node: box.node, constraintSpace }], null, ([space]) => {
		const result = layOutIn(box, space);
		if (result.fragment) recordFixedInlineSize(result.fragment, constraintSpace);
		return result;
	});
}

function layOutIn({ node, inputBreakToken, isPushed }, constraintSpace) {
	if (isPushed?.(constraintSpace)) return { isPushed: true };
	// A complete box is empty here, whatever its display.
	const Algorithm = inputBreakToken?.isComplete ? BlockContainerAlgorithm : getLayoutAlgorithm(node);
	const algorithm = new Algorithm(node, constraintSpace, inputBreakToken);
	const result = runQueue(algorithm.layout(), placeChildren, node.context);
	if (result.fragment) result.fragment.fragmentainerBlockOffset = constraintSpace.blockOffsetInFragmentainer;
	return result;
}

function measure(context, requests) {
	const fragments = [];
	while (fragments.length < requests.length) {
		const { batch, containerSpace } = nextBatch(requests.slice(fragments.length));
		for (const { node } of batch) {
			if (!node.hasContext) node.context = context;
		}
		if (batch[0].isIntrinsic) {
			fragments.push(...intrinsicSizes(batch));
			continue;
		}
		fragments.push(...withInlineSizes(batch, containerSpace, (spaces) => batch.map((request, i) => {
			const { node, constraintSpace } = request;
			if (request.container && node.isAbsolutelyPositioned) return null;
			const { fragment } = measureIn(request, spaces[i]);
			if (!fragment) return null;
			// A handler inside may have set a size of its own.
			if (node.element && fragment.cssInlineSize === null) {
				fragment.inlineSize = node.inlineSize;
				recordFixedInlineSize(fragment, constraintSpace);
			}
			if (!request.breakToken && !fragment.breakToken) {
				if (constraintSpace.fixedBlockSize !== null) fragment.blockSize = constraintSpace.fixedBlockSize;
				else if (containerSpace?.block != null && hasPercentageBlockSize(node)) fragment.blockSize = node.blockSize;
			}
			fragment.isMeasured = true;
			return fragment;
		})));
	}
	return fragments;
}

/**
 * The first requests that can be measured in one browser layout: each for a
 * different node, and all with the same space in the container.
 *
 * @param {LayoutRequest[]} requests
 * @returns {{ batch: LayoutRequest[], containerSpace: ReturnType<typeof childSpace> }}
 */
function nextBatch(requests) {
	const nodes = new Set();
	const [first] = requests;
	const containerSpace = childSpace(first);
	const end = requests.findIndex((request) => {
		const { inline, block } = childSpace(request) ?? {};
		if (nodes.has(request.node) || request.isIntrinsic !== first.isIntrinsic) return true;
		if (inline !== containerSpace?.inline || block !== containerSpace?.block) return true;
		nodes.add(request.node);
		return false;
	});
	return { batch: end < 0 ? requests : requests.slice(0, end), containerSpace };
}

/**
 * The content box a handler's container has while a child is measured, which
 * the child shrinks to fit and resolves its percentages against. Null for a
 * box measured in the container as it is.
 *
 * @param {LayoutRequest} request
 * @returns {{ inline: number, block: number|null }|null}
 */
function childSpace({ node, container, constraintSpace, isIntrinsic }) {
	if (!container || isIntrinsic || !node.element || node.isAbsolutelyPositioned || node.hasOrthogonalFlow) return null;
	const { fixedInlineSize, percentageInlineSize, availableInlineSize, availableBlockSize, blockFragmentationType } = constraintSpace;
	const block = constraintSpace.percentageBlockSize ??
		(blockFragmentationType === FRAGMENTATION_NONE && availableBlockSize > 0 && availableBlockSize < Infinity ? availableBlockSize : null);
	if (fixedInlineSize !== null && percentageInlineSize === null && block === null) return null;
	const inline = hasAutoInlineSize(node) && fixedInlineSize === null
		? availableInlineSize
		: percentageInlineSize ?? availableInlineSize;
	return { inline: Math.max(0, inline), block };
}

function hasAutoInlineSize(node) {
	return String(node.styleMap.get("inline-size")) === "auto";
}

function hasPercentageBlockSize(node) {
	const properties = ["block-size", "min-block-size", "max-block-size"];
	return properties.some((name) => String(node.styleMap.get(name)).includes("%"));
}

function intrinsicSizes(requests) {
	const nodes = requests.map(({ node }) => node);
	const text = nodes.find(({ element }) => !element);
	if (text) throw new TypeError(`${text.debugName} has no element to read intrinsicSizes() from`);
	const [min, max] = ["min-content", "max-content"].map((keyword) => {
		const sizes = new Map(nodes.filter(hasAutoInlineSize).map((node) => [node, keyword]));
		return withMeasuredSizes(sizes, null, null, () => nodes.map((node) => node.inlineSize));
	});
	return nodes.map((_, i) => ({ minContentSize: min[i], maxContentSize: max[i] }));
}

function measureIn({ node, breakToken, handlerScope }, space) {
	const constraintSpace = space.blockFragmentationType === FRAGMENTATION_NONE
		? new ConstraintSpace({ ...space, availableBlockSize: Infinity, fragmentainerBlockSize: Infinity })
		: space;
	const { context } = node;
	const { handlers, pushedFloats, removedFloats } = context;
	context.pushedFloats = new Set();
	context.removedFloats = new Set();
	try {
		if (handlerScope === "content") return layoutNode(node, constraintSpace, breakToken);
		if (handlerScope === null) return handlers.measure(() => layoutNode(node, constraintSpace, breakToken));
		const request = new LayoutRequest(node, constraintSpace, breakToken);
		request.handlerScope = handlerScope;
		return layoutWithHandlers(context, request, layOut);
	} finally {
		context.pushedFloats = pushedFloats;
		context.removedFloats = removedFloats;
	}
}

/**
 * Run a layout with every box measured at the inline size its space gives it.
 * Each size is written before the first box is read, so the batch costs one
 * browser layout, and taken off again after the last.
 *
 * @template T
 * @param {{ node: LayoutNode, constraintSpace: ConstraintSpace, container?: LayoutNode|null }[]} boxes
 * @param {ReturnType<typeof childSpace>} containerSpace - What `childSpace()` returns for each of the boxes
 * @param {(spaces: ConstraintSpace[]) => T} run - Given the space inside each size, which
 *   the boxes in it can be laid out in.
 * @returns {T}
 */
function withInlineSizes(boxes, containerSpace, run) {
	/** @type {Map<LayoutNode, number|string>} */
	const sizes = new Map();
	for (const { node, constraintSpace: { fixedInlineSize } } of boxes) {
		if (fixedInlineSize !== null) {
			if (!node.element) throw new TypeError(`${node.debugName} has no element to give a fixedInlineSize`);
			sizes.set(node, cssInlineSize(node, fixedInlineSize));
		} else if (containerSpace && hasAutoInlineSize(node)) {
			sizes.set(node, "fit-content");
		}
	}
	const spaces = boxes.map(({ constraintSpace: space }) => {
		if (space.fixedInlineSize === null) return space;
		return new ConstraintSpace({ ...space, availableInlineSize: space.fixedInlineSize, fixedInlineSize: null });
	});
	return withMeasuredSizes(sizes, boxes[0].container ?? null, containerSpace, () => run(spaces));
}

function withMeasuredSizes(sizes, container, space, run) {
	if (sizes.size === 0 && !space) return run();
	const contexts = new Set([...sizes.keys(), ...(space ? [container] : [])].map((node) => node.context));
	if (space) container.setChildSpace(space);
	const previous = [...sizes].map(([node, size]) => [node, node.setMeasuredInlineSize(size)]);
	for (const context of contexts) {
		context.layoutEpoch++;
		context.styleEpoch++;
	}
	try {
		return run();
	} finally {
		for (const [node, size] of previous) node.setMeasuredInlineSize(size);
		if (space) container.setChildSpace(null);
		for (const context of contexts) {
			context.layoutEpoch++;
			context.styleEpoch++;
		}
	}
}

function recordFixedInlineSize(fragment, { fixedInlineSize }) {
	if (fixedInlineSize === null) return;
	fragment.inlineSize = fixedInlineSize;
	fragment.cssInlineSize = cssInlineSize(fragment.node, fixedInlineSize);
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
