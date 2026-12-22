import { BlockBreakToken, findChildBreakToken } from "../fragmentation/tokens.js";
import {
	ConstraintSpace,
	FRAGMENTATION_NONE,
} from "../fragmentation/constraint-space.js";
import { Fragment } from "../fragmentation/fragment.js";
import { layoutItem } from "../layout/layout-request.js";

/** @import { EarlyBreak } from "../fragmentation/break-scoring.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

export const ALGORITHM_GRID = "GridData";

/**
 * Grid container layout algorithm.
 *
 * Grid items sharing the same row are parallel flows (same pattern
 * as table-row). Rows are stacked in the block direction with
 * breaks between rows.
 *
 * Grid row membership is determined from each item's gridRowStart
 * property. Items are assumed to span exactly one row (spanning
 * grid items are stubbed).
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
	#earlyBreakTarget = null;

	// Class A break scoring (earlyBreakTarget) is only implemented by
	// BlockContainerAlgorithm — grid breaks at row boundaries only.
	// The target is forwarded to descendants so a nested block can honor it.
	/**
	 * @param {LayoutNode} node - Grid container to lay out
	 * @param {ConstraintSpace} constraintSpace - Available fragmentainer space
	 * @param {BlockBreakToken|null} breakToken - Previous grid continuation
	 * @param {EarlyBreak|null} [earlyBreakTarget] - Descendant retry target
	 */
	constructor(node, constraintSpace, breakToken, earlyBreakTarget = null) {
		this.#node = node;
		this.#constraintSpace = constraintSpace;
		this.#breakToken = breakToken;
		this.#earlyBreakTarget = earlyBreakTarget;
		if (breakToken?.algorithmData?.type === ALGORITHM_GRID) {
			this.#startRow = breakToken.algorithmData.rowIndex;
		}
	}

	get node() {
		return this.#node;
	}

	*layout() {
		const children = this.#node.children;
		if (children.length === 0) return this.#emptyOutput();
		const gridRows = groupGridRows(children);
		yield* this.layoutRows(gridRows);
		return this.#buildOutput();
	}

	#emptyOutput() {
		const fragment = new Fragment(this.#node, 0);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;
		return { fragment, breakToken: null };
	}

	*layoutRows(gridRows) {
		const rowGap = this.#node.rowGap ?? 0;
		// A continuation numbers its rows from the first one it holds: the rows
		// left on earlier fragmentainers would otherwise stay as empty tracks,
		// each still followed by a gutter.
		const rowShift = this.#breakToken ? firstRowLine(gridRows[this.#startRow]) - 1 : 0;
		for (let rowIdx = this.#startRow; rowIdx < gridRows.length; rowIdx++) {
			const rowItems = gridRows[rowIdx];

			// The container token nests the broken row's per-item tokens under a
			// single row wrapper (childBreakTokens[0]); only the resumed row has
			// saved item tokens, so later rows start fresh.
			const rowBreakToken =
				rowIdx === this.#startRow ? (this.#breakToken?.childBreakTokens?.[0] ?? null) : null;

			// Lay out this grid row as parallel flows (table-row pattern)
			const rowResult = yield* this.layoutGridRow(
				rowItems,
				this.#blockOffset,
				rowBreakToken,
				rowShift,
			);

			this.#rowFragments.push(rowResult.fragment);
			this.#blockOffset += rowResult.fragment.blockSize;

			if (rowResult.anyBroke) {
				this.#buildContainerBreakToken(
					rowIdx,
					rowResult.breakToken ? [rowResult.breakToken] : [],
					rowResult.breakToken?.isAtBlockEnd && rowIdx === gridRows.length - 1,
				);
				break;
			}

			if (rowIdx + 1 >= gridRows.length) break;

			// Class A break between grid rows: if next row doesn't fit, bail.
			// The gutter is suppressed at the break (CSS Grid 2 §11.1).
			if (
				this.#constraintSpace.fragmentationType !== FRAGMENTATION_NONE &&
				this.#blockOffset + rowGap >=
					this.#constraintSpace.fragmentainerBlockSize -
						this.#constraintSpace.blockOffsetInFragmentainer
			) {
				this.#buildContainerBreakToken(rowIdx + 1, [], false, gridRows[rowIdx + 1][0]);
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

		const itemCount = rowItems.length;
		const itemInlineSize = this.#constraintSpace.availableInlineSize / itemCount;

		for (let i = 0; i < itemCount; i++) {
			const item = rowItems[i];
			const itemBreakToken = findChildBreakToken(rowBreakToken, item);
			const effectiveItemBreakToken = itemBreakToken?.isBreakBefore ? null : itemBreakToken;
			// Margins adjoining a break are truncated (CSS Fragmentation §5.2):
			// a resumed item has no start margin.
			const marginStart = effectiveItemBreakToken ? 0 : item.marginBlockStart || 0;

			const itemConstraint = new ConstraintSpace({
				availableInlineSize: itemInlineSize,
				availableBlockSize: this.#constraintSpace.availableBlockSize - blockOffset - marginStart,
				fragmentainerBlockSize: this.#constraintSpace.fragmentainerBlockSize,
				blockOffsetInFragmentainer:
					this.#constraintSpace.blockOffsetInFragmentainer + blockOffset + marginStart,
				fragmentationType: this.#constraintSpace.fragmentationType,
			});

			const result = yield* layoutItem(item, itemConstraint, itemBreakToken, this.#earlyBreakTarget);
			if (!result.fragment) {
				removedItems.push(item);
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
			const marginEnd = result.breakToken ? 0 : item.marginBlockEnd || 0;
			maxItemBlockSize = Math.max(
				maxItemBlockSize,
				marginStart + result.fragment.blockSize + marginEnd,
			);

			if (result.breakToken) {
				itemBreakTokens.push(result.breakToken);
				anyBroke = true;
				if (result.breakToken.continuesOwnBox) anyBrokeInFlow = true;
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
			rowToken.childBreakTokens = itemBreakTokens;
			rowToken.hasSeenAllChildren = true;
		}

		return { fragment: rowFragment, breakToken: rowToken, anyBroke };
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
		token.consumedBlockSize = (this.#breakToken?.consumedBlockSize || 0) + this.#blockOffset;
		token.sequenceNumber = (this.#breakToken?.sequenceNumber ?? -1) + 1;
		token.hasSeenAllChildren = false;
		// With its last row at its block-end the grid's own extent is complete
		// too; it continues only to carry the items' parallel flows (§2.1).
		token.isAtBlockEnd = isAtBlockEnd;
		token.childBreakTokens = childBreakTokens;
		token.algorithmData = {
			type: ALGORITHM_GRID,
			rowIndex,
			resumeItem,
		};
		this.#containerBreakToken = token;
	}

	#buildOutput() {
		const fragment = new Fragment(this.#node, this.#blockOffset, this.#rowFragments);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;
		if (this.#containerBreakToken) fragment.breakToken = this.#containerBreakToken;
		return { fragment, breakToken: fragment.breakToken || null };
	}
}

/**
 * The lowest numeric `grid-row-start` among a row's items.
 *
 * @param {LayoutNode[]} [rowItems] - Items of one grid row
 * @returns {number} The row's line number, 1 when no item names one
 */
function firstRowLine(rowItems = []) {
	let line = Infinity;
	for (const item of rowItems) {
		const start = item.gridRowStart;
		if (start > 0 && start < line) line = start;
	}
	return Number.isFinite(line) ? line : 1;
}

/**
 * Group grid children by row index.
 * Uses gridRowStart property; items without explicit placement
 * are assigned sequentially.
 */
function groupGridRows(children) {
	const rowMap = new Map();

	for (const child of children) {
		const rowStart = child.gridRowStart ?? null;

		if (rowStart != null) {
			const key = rowStart;
			if (!rowMap.has(key)) rowMap.set(key, []);
			rowMap.get(key).push(child);
		} else {
			// Auto-placed: each item gets its own row
			const nextRow = rowMap.size + 1;
			rowMap.set(nextRow, [child]);
		}
	}

	// Sort by row index and return as array of arrays
	return [...rowMap.entries()].sort((a, b) => a[0] - b[0]).map(([, items]) => items);
}
