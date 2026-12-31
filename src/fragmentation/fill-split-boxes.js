import { BOX_DECORATION_CLONE } from "../layout/element-layout-node.js";

/** @import { Fragment } from "./fragment.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

/**
 * Extend the pieces of split boxes to the end of the fragmentainer (CSS
 * Fragmentation §5.3). This runs once a fragmentainer's layout has settled:
 * breaks and the room left for parallel flows depend on the content alone, so
 * the root keeps the extent of its content.
 *
 * @param {Fragment} root - A fragmentainer's fragment
 * @param {number} blockEnd - Where its content area ends, as an offset in the
 *   fragmentainer
 * @returns {void}
 */
export function fillSplitBoxes(root, blockEnd) {
	fillContent(root, blockEnd - clonedBlockEnd(root));
}

/** The insets box-decoration-break: clone repeats at the end of a piece (§5.4). */
function clonedBlockEnd({ node, breakToken }) {
	if (!breakToken?.continuesOwnBox || node.boxDecorationBreak !== BOX_DECORATION_CLONE) return 0;
	return node.paddingBlockEnd + node.borderBlockEnd;
}

/** @returns {number} Where the split in-flow pieces in the fragment end, or -Infinity without any */
function fillContent(fragment, blockEnd) {
	if (fragment.multicolData) {
		fillColumns(fragment, blockEnd);
		return -Infinity;
	}
	// A table footer is below the rows, whether they fill the page or not.
	const footer = fragment.childFragments.find((child) => child.node?.isTableFooterGroup);
	const footerSize = footer ? footer.blockSize + fragment.node.borderSpacingBlock : 0;
	let contentEnd = -Infinity;
	for (const child of fragment.childFragments) {
		if (!child.node || child.node.isInlineNode) continue;
		const end = child === footer ? blockEnd : blockEnd - footerSize;
		// Flex lines and grid rows are anonymous and share their container's node.
		const childEnd = child.node === fragment.node ? fillContent(child, end) : fillBox(child, end);
		if (!child.isFloat && !child.isAbsolute) contentEnd = Math.max(contentEnd, childEnd + footerSize);
	}
	return contentEnd;
}

/** The last row of a multicol box that continues takes the height that is left, and others that of their columns. */
function fillColumns({ breakToken, multicolData, childFragments: columns }, blockEnd) {
	const { columnHeight, rowStarts } = multicolData;
	columns.forEach((column, i) => {
		const isOpen = breakToken && i >= rowStarts.at(-1);
		const columnSize = isOpen ? columnHeight : column.blockSize;
		fillContent(column, Math.min(blockEnd, column.fragmentainerBlockOffset + columnSize));
	});
}

function fillBox(fragment, blockEnd) {
	const { node, breakToken, fragmentainerBlockOffset: start } = fragment;
	if (start === null || fragment.margins !== null) return -Infinity;
	const isSplit = fragment.blockSize > 0 && continuesInPlace(fragment);
	const clonedEnd = clonedBlockEnd(fragment);
	const contentEnd = fillContent(fragment, blockEnd - clonedEnd) + clonedEnd;
	if (!isSplit) return -Infinity;

	const ownEnd = start + fragment.blockSize;
	const composedEnd = Math.max(ownEnd, contentEnd);
	// Rows and row groups are only as tall as their cells.
	const isFilled = !node.isTableRow && !node.isTableSection && !fragment.isBlockSizeSet;
	const room = (isFilled ? Math.max(composedEnd, blockEnd) : composedEnd) - ownEnd;
	const rest = remainingExtent(fragment);
	const isComplete = rest <= room;
	if (isComplete && (ownEnd + rest > blockEnd || !canClose(fragment))) return ownEnd;
	const growth = isComplete ? rest : room;
	if (isComplete) {
		breakToken.isAtBlockEnd = true;
		fragment.hasFixedBlockSize = true;
	}
	const isSizeFixed = fragment.hasFixedBlockSize && (isComplete || !node.isGridContainer);
	const isSized = isSizeFixed || fragment.needsBlockClip || fragment.multicolData !== null;
	if (!isSized) fragment.blockEndFill = Math.max(0, ownEnd + growth - composedEnd);
	fragment.blockSize += growth;
	if (rest < Infinity || hasOwnSize(node)) breakToken.consumedBlockSize += growth;
	return ownEnd + growth;
}

/**
 * Whether the box has a block size of its own. The extent added to its pieces
 * then counts towards that size, and not only towards its content.
 *
 * @param {LayoutNode} node
 * @returns {boolean} Whether it has a `height`, or a `min-height` beyond its insets
 */
export function hasOwnSize(node) {
	const { specified, min } = node.blockSizeLimits();
	const insets = node.paddingBlockStart + node.paddingBlockEnd + node.borderBlockStart + node.borderBlockEnd;
	return specified !== null || min > insets;
}

/** Whether the box continues on the next fragmentainer with nothing after it on this one. */
function continuesInPlace({ breakToken, isFloat }) {
	if (!breakToken?.continuesOwnBox) return false;
	if (!isFloat) return !breakToken.isDeferred;
	// Every float that continues is deferred, one that only holds a moved float too.
	const { childBreakTokens } = breakToken;
	return childBreakTokens.length === 0 || childBreakTokens.some((token) => token.continuesInFlow);
}

/**
 * What is left of the box's block size, or of its maximum, which the extent
 * added to a piece counts towards (CSS Fragmentation §5.3).
 */
function remainingExtent(fragment) {
	const { node, breakToken } = fragment;
	if (node.isTable || node.isTableSection || node.isTableRow || node.isTableCell) return Infinity;
	const { specified, min, max } = node.blockSizeLimits();
	const contentSize = isContentDone(breakToken) ? node.blockSize : Infinity;
	const extent = Math.max(min, Math.min(specified ?? contentSize, max));
	return Math.max(0, extent - breakToken.consumedBlockSize - clonedBlockEnd(fragment));
}

function isContentDone({ hasSeenAllChildren, childBreakTokens }) {
	return hasSeenAllChildren && !childBreakTokens.some((token) => token.continuesInFlow);
}

/**
 * Whether the box can end here, with the rest of its content as overflow
 * (§2.1). Layout closes most such boxes. It leaves the ones that only fit in
 * the room it reserves for the block-end insets of their ancestors.
 */
function canClose({ breakToken, multicolData }) {
	return (
		!multicolData &&
		breakToken.childBreakTokens.length > 0 &&
		!isContentDone(breakToken)
	);
}
