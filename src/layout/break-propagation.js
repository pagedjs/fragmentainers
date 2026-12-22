import { isForcedBreakValue } from "../fragmentation/tokens.js";

/** @import { LayoutNode } from "./layout-node-base.js" */

function edgeChild(node) {
	// Segment lookahead boxes have no computed child styles until mounted.
	if (node.element?.isConnected === false || node.isInlineFormattingContext ||
		node.isFlexContainer || node.isGridContainer || node.isTable || node.isMulticolContainer) {
		return null;
	}
	return node.children?.find((child) => !child.isOutOfFlow);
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
