import { isForcedBreakValue } from "../fragmentation/tokens.js";

/** @import { LayoutNode } from "./layout-node-base.js" */

function inFlow(child) {
	return !child.isOutOfFlow;
}

function edgeChild(node, end = false) {
	// Segment lookahead boxes have no computed child styles until mounted.
	if (node.element?.isConnected === false || node.isInlineFormattingContext ||
		node.isFlexContainer || node.isGridContainer || node.isTable || node.isMulticolContainer) {
		return null;
	}
	return end ? node.children?.findLast(inFlow) : node.children?.find(inFlow);
}

/**
 * CSS Break §3.1.1, §4.3: the last forced value in flow order wins.
 * @param {LayoutNode|null} node - Box following the break opportunity.
 * @returns {string|null} Effective break-before value.
 */
export function propagatedBreakBefore(node) {
	let value = node?.breakBefore ?? null;
	while (node && (node = edgeChild(node))) {
		if (isForcedBreakValue(node.breakBefore)) value = node.breakBefore;
	}
	return value;
}

/**
 * CSS Page §8.1: a named descendant overrides the used name at its edge.
 * @param {LayoutNode|null} node - Box bordering the break.
 * @param {boolean} [end] - Follow last in-flow children for the end value.
 * @returns {string|null} Propagated page name, or null for auto.
 */
export function edgePage(node, end = false) {
	let page = null;
	while (node) {
		page = node.page || page;
		node = edgeChild(node, end);
	}
	return page;
}
