import { BlockBreakToken, isForcedBreakValue } from "../fragmentation/tokens.js";

/** @import { LayoutNode } from "./layout-node-base.js" */

function inFlow(child) {
	return !child.isOutOfFlow;
}

/**
 * The child whose break and page values propagate to a box (CSS Break §3.1.1).
 *
 * @param {LayoutNode} node
 * @param {boolean} [end] - Take the last in-flow child instead of the first.
 * @returns {LayoutNode|null|undefined}
 */
export function edgeChild(node, end = false) {
	// Segment lookahead boxes have no computed child styles until mounted.
	if (node.element?.isConnected === false || node.isInlineFormattingContext ||
		node.isFlexContainer || node.isGridContainer || node.isTable || node.isMulticolContainer || node.isFlowThread) {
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
 * CSS Break §3.1.1, §4.3: the last forced value in flow order wins, which is
 * the outermost.
 * @param {LayoutNode} node - Box before the break opportunity.
 * @returns {string|null} Effective forced break-after value, or null.
 */
export function propagatedBreakAfter(node) {
	while (node && !isForcedBreakValue(node.breakAfter)) node = edgeChild(node, true);
	return node?.breakAfter ?? null;
}

/**
 * The forced break between two grid rows or flex lines, which take the break
 * values of their items (CSS Grid 2 §12, CSS Flexbox §10).
 *
 * @param {LayoutNode[]} items - Items before the break opportunity.
 * @param {LayoutNode[]} nextItems - Items after it.
 * @returns {BlockBreakToken|null} Token for the break before `nextItems`.
 */
export function forcedBreakBetween(items, nextItems) {
	const values = [...items.map(propagatedBreakAfter), ...nextItems.map(propagatedBreakBefore)];
	const value = values.findLast(isForcedBreakValue);
	return value ? BlockBreakToken.createBreakBefore(nextItems[0], true, value) : null;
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
		node = node.isAtomicInline ? null : edgeChild(node, end);
	}
	return page;
}
