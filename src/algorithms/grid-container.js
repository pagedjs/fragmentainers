import { BlockBreakToken, findChildBreakToken, isAvoidBreakValue } from "../fragmentation/tokens.js";
import {
	ConstraintSpace,
	FRAGMENTATION_NONE,
} from "../fragmentation/constraint-space.js";
import { Fragment, hasHandlerLayout } from "../fragmentation/fragment.js";
import { applyBreakInsideAvoid, BreakScore } from "../fragmentation/break-scoring.js";
import { forcedBreakBetween } from "../layout/break-propagation.js";
import { hasOwnSize } from "../fragmentation/fill-split-boxes.js";
import { isClippedAway } from "../layout/layout-helpers.js";
import { EXTENT_TOLERANCE } from "../measurement/line-box.js";
import { containingBlockOffset, layoutAbsoluteChildren } from "./absolute-children.js";
import { LayoutRequest } from "../layout/layout-request.js";

/** @import { LayoutNode } from "../layout/layout-node-base.js" */

export const ALGORITHM_GRID = "GridData";

/**
 * Grid container layout algorithm.
 *
 * Grid items sharing the same row are parallel flows (same pattern
 * as table-row). Rows are stacked in the block direction with
 * breaks between rows.
 *
 * An item belongs to the row its `grid-row-start` names, or else to the row
 * the browser placed it in. An item spanning several rows shares them only in a
 * grid that fits the space left. In one that breaks, the continuation can
 * auto-place its items in other columns, so rows stack after the spanning item.
 *
 * @returns {GridAlgorithm} Grid container layout algorithm
 */
export class GridAlgorithm {
	#node;
	#constraintSpace;
	#breakToken;

	#rowFragments = [];
	#blockOffset = 0;
	#startRow = 0;
	#containerBreakToken = null;
	#breakScore = BreakScore.PERFECT;
	#sharesSpannedRows = false;

	/**
	 * @param {LayoutNode} node - Grid container to lay out
	 * @param {ConstraintSpace} constraintSpace - Available fragmentainer space
	 * @param {BlockBreakToken|null} breakToken - Previous grid continuation
	 */
	constructor(node, constraintSpace, breakToken) {
		this.#node = node;
		this.#constraintSpace = constraintSpace;
		this.#breakToken = breakToken;
		if (!breakToken) this.#blockOffset = node.paddingBlockStart + node.borderBlockStart;
	}

	get node() {
		return this.#node;
	}

	*layout() {
		const { gridRows: measured, blockSize } = this.#node;
		this.#sharesSpannedRows = this.#breakToken
			? this.#breakToken.algorithmData.sharesSpannedRows
			: measured?.hasSpanningItems &&
				blockSize <= this.#constraintSpace.availableBlockSize + EXTENT_TOLERANCE;
		const isStacked = measured?.hasSpanningItems && !this.#sharesSpannedRows;
		const gridRows = groupGridRows(this.#node, isStacked ? null : measured);
		if (this.#breakToken) this.#findStartRow(gridRows);
		yield* this.layoutRows(gridRows);
		return yield* this.#buildOutput(gridRows.length);
	}

	/**
	 * A fragmentainer of another width can fit another number of auto-repeated
	 * columns, so the row to resume at is found by its item.
	 */
	#findStartRow(gridRows) {
		const { algorithmData, childBreakTokens } = this.#breakToken;
		const rowToken = childBreakTokens.find((token) => !token.isAbsolute);
		const resumeItem = algorithmData.resumeItem ?? rowToken?.childBreakTokens?.[0]?.node;
		if (!resumeItem) {
			this.#startRow = gridRows.length;
			return;
		}
		this.#startRow = gridRows.findIndex(({ items }) => items.includes(resumeItem));
		const { items } = gridRows[this.#startRow];
		items.splice(0, items.indexOf(resumeItem));
	}

	*layoutRows(gridRows) {
		if (this.#startRow >= gridRows.length) return;
		const rowGap = this.#node.rowGap ?? 0;
		const { blockFragmentationType, availableBlockSize } = this.#constraintSpace;
		// A continuation numbers its rows from the first one it holds: the rows
		// left on earlier fragmentainers would otherwise stay as empty tracks,
		// each still followed by a gutter.
		const rowShift = this.#breakToken ? gridRows[this.#startRow].line - 1 : 0;
		// Where this fragment starts in the browser's layout of the grid.
		let origin = this.#breakToken
			? Math.max(gridRows[this.#startRow].start, this.#breakToken.algorithmData.measuredOffset)
			: 0;
		for (let rowIdx = this.#startRow; rowIdx < gridRows.length; rowIdx++) {
			const { items: rowItems, end: rowEnd } = gridRows[rowIdx];

			// The container token nests the broken row's per-item tokens under a
			// single row wrapper; only the resumed row has saved item tokens, so
			// later rows start fresh.
			const rowBreakToken =
				rowIdx === this.#startRow
					? (this.#breakToken?.childBreakTokens?.find((token) => !token.isAbsolute) ?? null)
					: null;

			// Lay out this grid row as parallel flows (table-row pattern)
			const rowResult = yield* this.layoutGridRow(
				rowItems,
				this.#blockOffset,
				rowBreakToken,
				rowShift,
			);

			// A track can be larger than the items in it.
			const { fragment } = rowResult;
			if (hasHandlerLayout(fragment) || (this.#breakToken && rowItems.some(holdsMulticol))) {
				origin = rowEnd - this.#blockOffset - fragment.blockSize;
			} else if (!rowResult.anyBroke) {
				const trackSize = rowEnd - origin - this.#blockOffset;
				fragment.blockSize = this.#sharesSpannedRows && !this.#breakToken
					? trackSize
					: Math.max(fragment.blockSize, trackSize);
			}

			const isCut =
				blockFragmentationType !== FRAGMENTATION_NONE &&
				this.#blockOffset + fragment.blockSize > availableBlockSize + EXTENT_TOLERANCE &&
				rowItems.some((item) => isAvoidBreakValue(item.breakInside, blockFragmentationType));
			if (
				this.#rowFragments.length > 0 &&
				(isCut || rowResult.breakScore > BreakScore.PERFECT)
			) {
				for (const item of rowItems) this.#node.context.handlers.discardLayout(item);
				this.#blockOffset -= rowGap;
				this.#buildContainerBreakToken(rowIdx, [], false, rowItems[0]);
				break;
			}

			this.#rowFragments.push(fragment);
			this.#blockOffset += fragment.blockSize;

			if (rowResult.anyBroke) {
				this.#breakScore = rowResult.breakScore;
				this.#buildContainerBreakToken(
					rowIdx,
					rowResult.breakToken ? [rowResult.breakToken] : [],
					rowResult.breakToken?.isAtBlockEnd && rowIdx === gridRows.length - 1,
				);
				break;
			}

			if (rowIdx + 1 >= gridRows.length) break;

			const nextItems = gridRows[rowIdx + 1].items;
			const forcedBreak = forcedBreakBetween(rowItems, nextItems);

			// Class A break between grid rows: if next row doesn't fit, bail.
			// The gutter is suppressed at the break (CSS Grid 2 §11.1).
			if (
				this.#constraintSpace.blockFragmentationType !== FRAGMENTATION_NONE &&
				(forcedBreak || this.#blockOffset + rowGap >=
					this.#constraintSpace.fragmentainerBlockSize -
						this.#constraintSpace.blockOffsetInFragmentainer)
			) {
				this.#buildContainerBreakToken(rowIdx + 1, forcedBreak ? [forcedBreak] : [], false, nextItems[0]);
				break;
			}
			this.#blockOffset += rowGap;
		}
	}

	*layoutGridRow(rowItems, blockOffset, rowBreakToken = null, rowShift = 0) {
		const itemFragments = [];
		const itemBreakTokens = [];
		const removedItems = [];
		let maxItemBlockSize = 0;
		let anyBroke = false;
		let anyBrokeInFlow = false;
		let breakScore = BreakScore.PERFECT;

		const itemCount = rowItems.length;
		const itemInlineSize = this.#constraintSpace.availableInlineSize / itemCount;

		const results = yield rowItems.map((item) => {
			const itemBreakToken = findChildBreakToken(rowBreakToken, item);
			const effectiveItemBreakToken = itemBreakToken?.isBreakBefore ? null : itemBreakToken;
			// Margins adjoining a break are truncated (CSS Fragmentation §5.2):
			// a resumed item has no start margin.
			const marginStart = effectiveItemBreakToken ? 0 : item.marginBlockStart || 0;

			const itemConstraint = new ConstraintSpace({
				availableInlineSize: item.inlineSize ?? itemInlineSize,
				availableBlockSize: this.#constraintSpace.availableBlockSize - blockOffset - marginStart,
				fragmentainerBlockSize: this.#constraintSpace.fragmentainerBlockSize,
				blockOffsetInFragmentainer:
					this.#constraintSpace.blockOffsetInFragmentainer + blockOffset + marginStart,
				containingBlockOffset: containingBlockOffset(this.#node, this.#constraintSpace, this.#breakToken),
				blockFragmentationType: this.#constraintSpace.blockFragmentationType,
				isBreakBeforeTaken: !!rowBreakToken?.isBreakBefore,
				isNewFormattingContext: true,
			});

			return new LayoutRequest(item, itemConstraint, itemBreakToken);
		});

		for (let i = 0; i < itemCount; i++) {
			const item = rowItems[i];
			const result = results[i];
			if (!result.fragment) {
				removedItems.push({ node: item, constraintSpace: result.constraintSpace });
				itemBreakTokens.push(result.breakToken && BlockBreakToken.createDeferred(result.breakToken));
				if (result.breakToken) anyBroke = anyBrokeInFlow = true;
				continue;
			}

			// Only positive line numbers move: auto, span and negative
			// (end-relative) lines mean the same in the renumbered grid.
			if (rowShift > 0 && item.gridRowStart > rowShift) {
				result.fragment.gridRowStart = item.gridRowStart - rowShift;
				if (item.gridRowEnd > rowShift) {
					result.fragment.gridRowEnd = item.gridRowEnd - rowShift;
				}
			}
			itemFragments.push(result.fragment);
			const marginStart = result.inputBreakToken ? 0 : item.marginBlockStart || 0;
			const marginEnd = result.breakToken ? 0 : item.marginBlockEnd || 0;
			maxItemBlockSize = Math.max(
				maxItemBlockSize,
				marginStart + result.fragment.blockSize + marginEnd,
			);

			if (result.breakToken) {
				itemBreakTokens.push(result.breakToken);
				anyBroke = true;
				if (result.breakToken.continuesOwnBox) {
					anyBrokeInFlow = true;
					const itemScore = result.breakScore ??
						applyBreakInsideAvoid(item, BreakScore.PERFECT, this.#constraintSpace.blockFragmentationType);
					breakScore = Math.max(breakScore, itemScore);
				}
			} else {
				itemBreakTokens.push(null);
			}
		}

		// Parallel flow rule: completed items need isAtBlockEnd tokens
		if (anyBroke) {
			for (let i = 0; i < itemBreakTokens.length; i++) {
				if (itemBreakTokens[i] === null) {
					const doneToken = new BlockBreakToken(rowItems[i]);
					doneToken.isAtBlockEnd = true;
					doneToken.hasSeenAllChildren = true;
					itemBreakTokens[i] = doneToken;
				}
			}
		}

		const rowFragment = new Fragment(this.#node, maxItemBlockSize, itemFragments);
		rowFragment.inlineSize = this.#constraintSpace.availableInlineSize;
		rowFragment.removedChildren = removedItems;

		let rowToken = null;
		if (anyBroke) {
			rowToken = new BlockBreakToken(this.#node);
			// Every item at its block-end leaves the row's own extent complete:
			// it continues only to carry their parallel flows (§2.1).
			rowToken.isAtBlockEnd = !anyBrokeInFlow;
			rowToken.childBreakTokens = itemBreakTokens.filter(Boolean);
			rowToken.hasSeenAllChildren = true;
		}

		return { fragment: rowFragment, breakToken: rowToken, anyBroke, breakScore };
	}

	/**
	 * @param {number} rowIndex - Row the container resumes at
	 * @param {BlockBreakToken[]} [childBreakTokens] - The broken row's token, if it broke inside
	 * @param {boolean} [isAtBlockEnd]
	 * @param {LayoutNode|null} [resumeItem] - First item of the resume row when
	 *   no item of it has a token: the break fell between two rows, and an
	 *   index alone does not say where in the source layout resumes.
	 */
	#buildContainerBreakToken(rowIndex, childBreakTokens = [], isAtBlockEnd = false, resumeItem = null) {
		const token = new BlockBreakToken(this.#node);
		token.sequenceNumber = (this.#breakToken?.sequenceNumber ?? -1) + 1;
		// With its last row at its block-end the grid's own extent is complete
		// too; it continues only to carry the items' parallel flows (§2.1).
		token.isAtBlockEnd = isAtBlockEnd;
		token.childBreakTokens = childBreakTokens;
		// A token at the block end without child tokens is complete.
		if (resumeItem) childBreakTokens.push(BlockBreakToken.createBreakBefore(resumeItem));
		token.algorithmData = {
			type: ALGORITHM_GRID,
			rowIndex,
			resumeItem,
			sharesSpannedRows: this.#sharesSpannedRows,
			// Where the browser's layout of the grid resumes. The box itself can
			// have used more of its block size, by filling a fragmentainer.
			measuredOffset: (this.#breakToken?.algorithmData.measuredOffset ?? 0) + this.#blockOffset,
		};
		this.#containerBreakToken = token;
	}

	/**
	 * Resolve the fragment's block size against `height`, `min-height` and
	 * `max-height` (CSS2 §10.7, CSS Fragmentation §5.3).
	 *
	 * @param {Fragment} fragment - The container's fragment, as tall as its rows
	 * @param {boolean} contentDone - Whether every row is complete
	 * @returns {boolean} Whether the box ends in this fragmentainer
	 */
	#applyBlockSize(fragment, contentDone) {
		const { availableBlockSize, blockFragmentationType } = this.#constraintSpace;
		// Content is placed even where the insets of the parent leave no room.
		const room = availableBlockSize > 0 ? availableBlockSize : fragment.blockSize;
		const available = blockFragmentationType === FRAGMENTATION_NONE ? Infinity : room;
		const { specified, min, max } = this.#node.blockSizeLimits();
		const consumed = this.#breakToken?.consumedBlockSize ?? 0;
		const largest = Math.max(min, Math.min(specified ?? max, max)) - consumed;
		const smallest = specified === null ? min - consumed : largest;
		const isSized = hasOwnSize(this.#node);
		fragment.hasFixedBlockSize = isSized;
		if (!contentDone && !this.#rowFragments.some((row) => row.blockSize > 0)) return false;

		const size = contentDone ? Math.max(smallest, Math.min(fragment.blockSize, largest)) : largest;
		if ((size < Infinity && size <= available) || (contentDone && size < largest && smallest <= available)) {
			fragment.hasFixedBlockSize ||= size === largest;
			fragment.blockSize = size;
			return true;
		}
		if (contentDone) fragment.blockSize = available;
		else if (isSized || largest < Infinity) fragment.blockSize = Math.min(fragment.blockSize, available);
		return false;
	}

	*#buildOutput(rowCount) {
		const contentDone = !this.#containerBreakToken?.continuesOwnBox;
		const isPastBlockEnd = !!this.#breakToken?.isAtBlockEnd;
		if (contentDone && this.#rowFragments.length > 0) {
			this.#blockOffset += this.#node.paddingBlockEnd + this.#node.borderBlockEnd;
		}
		const fragment = new Fragment(this.#node, isPastBlockEnd ? 0 : this.#blockOffset, this.#rowFragments);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;
		const isAtBlockEnd = isPastBlockEnd || this.#applyBlockSize(fragment, contentDone);
		const absoluteTokens = yield* layoutAbsoluteChildren(
			fragment,
			this.#constraintSpace,
			this.#breakToken,
			!isAtBlockEnd,
		);
		fragment.needsBlockClip = fragment.childFragments.length === 0;
		if (!isAtBlockEnd || absoluteTokens.length > 0) {
			if (!this.#containerBreakToken) this.#buildContainerBreakToken(rowCount);
			this.#containerBreakToken.childBreakTokens.push(...absoluteTokens);
		}
		const token = this.#containerBreakToken;
		if (token) {
			token.consumedBlockSize = (this.#breakToken?.consumedBlockSize ?? 0) + fragment.blockSize;
			token.hasSeenAllChildren = contentDone;
			token.isAtBlockEnd = isAtBlockEnd;
			if (!isClippedAway(token)) fragment.breakToken = token;
		}
		const { blockFragmentationType } = this.#constraintSpace;
		const breakScore = applyBreakInsideAvoid(this.#node, this.#breakScore, blockFragmentationType);
		return { fragment, breakToken: fragment.breakToken || null, breakScore };
	}
}

/** Whether an item is measured in one column, taller than it is laid out. */
function holdsMulticol({ element }) {
	return element?.matches("[data-one-column], :has([data-one-column])") ?? false;
}

/**
 * Group the items of a grid container by row, in row order.
 *
 * @param {LayoutNode} node - Grid container
 * @param {LayoutNode["gridRows"]} measured - The browser's rows, if known
 * @returns {Array<{ line: number, items: LayoutNode[], start: number, end: number }>}
 *   Each row's first line number, and the extent of its tracks and of any
 *   without items after them, zero when the browser has not measured them
 */
function groupGridRows(node, measured) {
	const rows = new Map();
	node.children.forEach((child, i) => {
		if (child.isAbsolutelyPositioned) return;
		const line =
			child.gridRowStart > 0 ? child.gridRowStart : (measured?.childRows[i] ?? rows.size) + 1;
		if (!rows.has(line)) rows.set(line, []);
		rows.get(line).push(child);
	});
	const lines = [...rows.keys()].sort((a, b) => a - b);
	return lines.map((line, i) => ({
		line,
		items: rows.get(line),
		start: measured?.rows[line - 1]?.start ?? 0,
		end: measured?.rows[(lines[i + 1] ?? measured.rows.length + 1) - 2]?.end ?? 0,
	}));
}
