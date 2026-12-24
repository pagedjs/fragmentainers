import { ConstraintSpace } from "../fragmentation/constraint-space.js";
import { BlockBreakToken, findChildBreakToken } from "../fragmentation/tokens.js";
import { layoutItem } from "../layout/layout-request.js";

/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { LayoutRequest } from "../layout/layout-request.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

/**
 * Block offset in the fragmentainer where the containing block for absolutely
 * positioned descendants of a grid or flex container begins (CSS2 §10.1).
 *
 * @param {LayoutNode} node - Grid or flex container
 * @param {ConstraintSpace} constraintSpace
 * @param {BlockBreakToken|null} breakToken - The container's continuation
 * @returns {number} Offset in CSS pixels
 */
export function containingBlockOffset(node, constraintSpace, breakToken) {
	if (!node.establishesAbsoluteContainingBlock) return constraintSpace.containingBlockOffset;
	const isResumed = breakToken?.isAtBlockEnd || breakToken?.consumedBlockSize > 0;
	return constraintSpace.blockOffsetInFragmentainer + (isResumed ? 0 : node.borderBlockStart || 0);
}

/**
 * Lay out the absolutely positioned children of a grid or flex container into
 * its fragment. Their containing block and static position come from the
 * container, not from a row or line (CSS Grid §9, CSS Flexbox §4.1).
 *
 * @param {Fragment} fragment - The container's fragment, holding its rows or lines
 * @param {ConstraintSpace} constraintSpace - The container's space
 * @param {BlockBreakToken|null} breakToken - The container's continuation
 * @param {boolean} continues - Whether the container's own box continues. A
 *   child anchored to its block-end then waits for the last fragment.
 * @returns {Generator<LayoutRequest, BlockBreakToken[]>} Tokens of the children that continue
 */
export function* layoutAbsoluteChildren(fragment, constraintSpace, breakToken, continues) {
	const { node, childFragments, removedChildren } = fragment;
	const { children } = node;
	const breakTokens = [];
	for (const [index, child] of children.entries()) {
		const token = findChildBreakToken(breakToken, child);
		if (!child.isAbsolutelyPositioned || (breakToken && !token)) continue;

		const isStatic = child.hasStaticBlockPosition;
		const isEndAnchored = child.hasAutoBlockStartInset && !isStatic;
		let start = constraintSpace.blockOffsetInFragmentainer;
		if (!token || token.isBreakBefore) {
			if (isEndAnchored && continues) {
				breakTokens.push(BlockBreakToken.createBreakBefore(child));
				continue;
			}
			if (isStatic) {
				start += node.borderBlockStart + node.paddingBlockStart + child.marginBlockStart;
			} else if (isEndAnchored) {
				start = 0;
			} else {
				const offset = containingBlockOffset(node, constraintSpace, breakToken);
				start = offset + (child.insetBlockStart ?? 0) + child.marginBlockStart;
			}
		}

		const childSpace = new ConstraintSpace({
			availableInlineSize: child.inlineSize ?? constraintSpace.availableInlineSize,
			fragmentainerBlockSize: constraintSpace.fragmentainerBlockSize,
			blockOffsetInFragmentainer: start,
			fragmentationType: constraintSpace.fragmentationType,
			fragmentainerContentStart: constraintSpace.isAtFragmentainerStart
				? start
				: constraintSpace.fragmentainerContentStart,
		});
		const result = yield* layoutItem(child, childSpace, token);
		if (result.fragment) {
			result.fragment.isAbsolute = true;
			// Boxes of the same z-index paint in source order (CSS2 Appendix E).
			const next = childFragments.findIndex(
				({ childFragments: [item] }) => item && children.indexOf(item.node) > index,
			);
			childFragments.splice(next < 0 ? childFragments.length : next, 0, result.fragment);
			if (result.breakToken) breakTokens.push(result.breakToken);
		} else {
			removedChildren.push(child);
			if (result.breakToken) breakTokens.push(BlockBreakToken.createDeferred(result.breakToken));
		}
	}
	for (const token of breakTokens) token.isAbsolute = true;
	return breakTokens;
}
