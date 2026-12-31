import { HORIZONTAL_AXES } from "../layout/flow-axes.js";
import { DEFAULT_OVERFLOW_THRESHOLD } from "../layout/layout-helpers.js";
import { isContinuation } from "./tokens.js";
import { resolveComposedCounters } from "./counter-state.js";
import { Fragmentainer } from "./fragmentainer.js";

/** @import { Fragment } from "./fragment.js" */

/**
 * Resolve the fields and handler placements of one fragmentainer, without its
 * content.
 *
 * @param {Fragment} fragment - The fragmentainer's root fragment
 * @param {Fragment|null} previous - Root fragment of the fragmentainer before it
 * @param {number} index - Absolute fragmentainer index
 * @param {object[]} [handlers] - Handlers in registration order
 * @returns {Fragmentainer}
 */
export function resolveFragmentainer(fragment, previous, index, handlers = []) {
	const fragmentainer = new Fragmentainer();
	fragmentainer.index = index;
	fragmentainer.constraints = fragment.constraints;
	fragmentainer.page = fragment.page;
	fragmentainer.pages = fragment.pages;
	fragmentainer.isFirst = fragment.isFirst;
	fragmentainer.isLast = fragment.isLast;
	fragmentainer.isBlank = fragment.isBlank;
	fragmentainer.blockSize = fragment.blockSize;
	fragmentainer.bodyMarginOffset = fragment.bodyMarginOffset;
	fragmentainer.reservedBlockStart = fragment.reservedBlockStart;
	fragmentainer.blockFlow = flowAxesOf(fragment).blockFlow;
	const token = previous?.breakToken ?? null;
	if (fragment.node?.boxDecorationBreak !== "clone") {
		// The body has ended in fragmentainers that only drain a parallel flow.
		const pastBody = !!previous && !previous.isBlank && !token;
		fragmentainer.sliceStart = pastBody || isContinuation(token);
		fragmentainer.sliceEnd = pastBody || !!fragment.breakToken?.continuesOwnBox;
	}
	if (fragmentainer.isBlank) {
		fragmentainer.beforeBody = fragment.breakToken === null;
	} else {
		fragmentainer.overflowThreshold = findLastIFCLineHeight(fragment) || DEFAULT_OVERFLOW_THRESHOLD;
	}
	for (const [slot, handler] of handlers.entries()) {
		const { data, placed } = fragment.handlerPlacements?.get(handler) ?? {};
		const result = handler.resolveFragmentainerData({ fragment, previous, fragmentainer, data, placed });
		if (result || data !== undefined || placed) {
			const resolved = result
				? {
					data: "data" in result ? result.data : data,
					placed: "placed" in result ? result.placed : placed,
				}
				: { data, placed };
			fragmentainer.setPlacement(slot, resolved);
		}
	}
	return fragmentainer;
}

/**
 * Resolve the content of a fragmentainer that is composed, while
 * its break tokens, counter state and measured layout nodes are available.
 *
 * @param {Fragmentainer} fragmentainer - Receives the content
 * @param {Fragment} fragment - The fragmentainer's root fragment
 * @param {Fragment|null} previous - Root fragment of the fragmentainer before it
 * @param {object[]} [handlers] - Handlers in registration order
 * @returns {void}
 */
export function resolveContent(fragmentainer, fragment, previous, handlers = []) {
	if (fragmentainer.isBlank) return;
	fragmentainer.content = fragment.forComposition(previous?.breakToken ?? null);
	resolveComposedCounters(fragmentainer.content, fragment, previous?.counterState);
	fragmentainer.fixedBoxes = fragment.fixedBoxes;
	if (fragment.flowFragments) {
		const flows = handlers.map((handler) => handler.getFlow());
		fragmentainer.flowFragments = fragment.flowFragments.map(({ flow, fragment: child, breakToken }) => {
			const slot = flows.indexOf(flow);
			if (slot < 0) throw new Error("Parallel flow has no registered handler");
			return { slot, fragment: child.forComposition(breakToken) };
		});
	}
}

/**
 * The flow axes of the root fragment's flow, or the horizontal-tb axes when
 * its node has no flow context.
 *
 * @param {Fragment} fragment
 * @returns {import("../layout/flow-axes.js").FlowAxes}
 */
function flowAxesOf(fragment) {
	const node = fragment.node;
	return node?.hasContext ? node.context.axes : HORIZONTAL_AXES;
}

/**
 * Walk the fragment tree bottom-up to find the last (deepest) IFC's
 * cached lineHeight. IFC nodes have lineHeight cached during layout,
 * so this works correctly even after the measurer is released and
 * elements are detached from the DOM.
 */
function findLastIFCLineHeight(fragment) {
	const children = fragment.childFragments;
	for (let i = children.length - 1; i >= 0; i--) {
		const child = children[i];
		if (!child.node) continue;
		if (child.node.isInlineNode) {
			return child.node.lineHeight;
		}
		const result = findLastIFCLineHeight(child);
		if (result) return result;
	}
	return null;
}
