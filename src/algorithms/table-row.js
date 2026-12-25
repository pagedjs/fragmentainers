import { BlockBreakToken } from "../fragmentation/tokens.js";
import { ConstraintSpace } from "../fragmentation/constraint-space.js";
import { Fragment, hasHandlerLayout } from "../fragmentation/fragment.js";
import { layoutItem } from "../layout/layout-request.js";
import { findChildBreakToken, hasOnlyForcedInFlowBreaks } from "../fragmentation/tokens.js";
import { BreakScore, applyBreakInsideAvoid } from "../fragmentation/break-scoring.js";

/** @import { LayoutNode } from "../layout/layout-node-base.js" */

export const ALGORITHM_TABLE_ROW = "TableRowData";

/**
 * Table row layout algorithm — parallel flow.
 *
 * Each cell is yielded independently. All cells get break tokens
 * when any cell overflows (completed cells get isAtBlockEnd = true).
 * The tallest cell drives the break point.
 *
 * The row's block-size is the maximum of its cells' specified heights and
 * the minimum height their content requires (CSS 2.1 §17.5.3). A cell's
 * fragment carries only the latter: the block container sizes a cell by
 * its content, never by its `height`, because the row owns that size.
 *
 * @returns {TableRowAlgorithm} Table row layout algorithm
 */
export class TableRowAlgorithm {
	#node;
	#constraintSpace;
	#breakToken;

	#cellFragments = [];
	#cellBreakTokens = [];
	#removedCells = [];
	#isLastResort = false;
	#maxCellBlockSize = 0;
	#anyChildBroke = false;
	#anyChildBrokeInFlow = false;
	#breakScore = BreakScore.PERFECT;

	/**
	 * @param {LayoutNode} node - Table row to lay out
	 * @param {ConstraintSpace} constraintSpace - Available fragmentainer space
	 * @param {BlockBreakToken|null} breakToken - Previous row continuation
	 */
	constructor(node, constraintSpace, breakToken) {
		this.#node = node;
		this.#constraintSpace = constraintSpace;
		this.#breakToken = breakToken;
	}

	get node() {
		return this.#node;
	}

	*layout() {
		const cells = this.#node.cells || this.#node.children;
		yield* this.layoutCells(cells);
		if (this.#isStuck()) {
			for (const cell of cells) this.#node.context.handlers.discardLayout(cell);
			return yield* this.#layoutAsLastResort();
		}
		if (this.#anyChildBroke) this.#fillCompletedCellTokens(cells);
		return this.#buildOutput();
	}

	/** Whether the row placed nothing although the flow already broke before it. */
	#isStuck() {
		return (
			!this.#isLastResort &&
			this.#constraintSpace.isBreakBeforeTaken &&
			this.#anyChildBrokeInFlow &&
			this.#maxCellBlockSize === 0
		);
	}

	/** Another break would give the cells no more room, so they place what does not fit. */
	#layoutAsLastResort() {
		const row = new TableRowAlgorithm(this.#node, this.#constraintSpace, this.#breakToken);
		row.#isLastResort = true;
		return row.layout();
	}

	*layoutCells(cells) {
		const cellCount = cells.length;
		const { isBreakBeforeTaken, fragmentainerContentStart, isAtFragmentainerStart, floatContext } = this.#constraintSpace;
		// The flow already broke before the row or in it, so what is above it is not content.
		const resumedStart = isBreakBeforeTaken || this.#breakToken ? { fragmentainerContentStart, isAtFragmentainerStart } : null;
		// Other rows and repeated headers separate a cell from the start of the page.
		const cellFloatContext = floatContext && { ...floatContext, delta: null };
		for (let i = 0; i < cellCount; i++) {
			const cell = cells[i];
			const cellBreakToken = findChildBreakToken(this.#breakToken, cell);
			const effectiveCellBreakToken = cellBreakToken?.isBreakBefore ? null : cellBreakToken;

			// Each cell gets the full inline size allocated by the table
			// (simplified — real implementation uses column widths)
			const cellInlineSize =
				cell.cellInlineSize || this.#constraintSpace.availableInlineSize / cellCount;

			const cellConstraint = new ConstraintSpace({
				availableInlineSize: cellInlineSize,
				availableBlockSize: this.#constraintSpace.availableBlockSize,
				fragmentainerBlockSize: this.#constraintSpace.fragmentainerBlockSize,
				blockOffsetInFragmentainer: this.#constraintSpace.blockOffsetInFragmentainer,
				containingBlockOffset: this.#node.establishesAbsoluteContainingBlock
					? this.#constraintSpace.blockOffsetInFragmentainer
					: this.#constraintSpace.containingBlockOffset,
				fragmentationType: this.#constraintSpace.fragmentationType,
				...resumedStart,
				isLastResort: this.#isLastResort,
				floatContext: cellFloatContext,
			});

			const result = yield* layoutItem(cell, cellConstraint, cellBreakToken);
			if (!result.fragment) {
				this.#removedCells.push(cell);
				this.#cellBreakTokens.push(result.breakToken && BlockBreakToken.createDeferred(result.breakToken));
				if (result.breakToken) this.#anyChildBroke = this.#anyChildBrokeInFlow = true;
				continue;
			}

			this.#cellFragments.push(result.fragment);

			// Raise a cell laid out whole to its specified `height` / `min-height`
			// (CSS 2.1 §17.5.3); `intrinsicBlockSize` folds those in with the
			// cell's content minimum. A fragmented or continued cell keeps its
			// laid-out extent. The browser-reported `blockSize` is never used: it
			// is already stretched to the row's tallest cell.
			let cellBlockSize = result.fragment.blockSize;
			if (
				!effectiveCellBreakToken?.consumedBlockSize &&
				!effectiveCellBreakToken?.isAtBlockEnd &&
				!result.breakToken &&
				!result.fragment.isBlockSizeSet &&
				cell.intrinsicBlockSize > cellBlockSize
			) {
				cellBlockSize = effectiveCellBreakToken || hasHandlerLayout(result.fragment)
					? Math.max(cellBlockSize, specifiedMinimum(cell), this.#node.computedBlockSize())
					: cell.intrinsicBlockSize;
				result.fragment.blockSize = cellBlockSize;
				const { availableBlockSize, fragmentationType } = this.#constraintSpace;
				if (cellBlockSize > availableBlockSize && !this.#node.joiningCells?.has(cell)) {
					// CSS Fragmentation §5.3: the rest of the height continues.
					cellBlockSize = availableBlockSize;
					result.breakToken = new BlockBreakToken(cell);
					result.breakToken.consumedBlockSize = cellBlockSize;
					result.breakToken.hasSeenAllChildren = true;
					result.breakScore = applyBreakInsideAvoid(cell, BreakScore.PERFECT, fragmentationType);
					result.fragment.breakToken = result.breakToken;
					result.fragment.blockSize = cellBlockSize;
					result.fragment.hasFixedBlockSize = true;
				}
			}
			this.#maxCellBlockSize = Math.max(this.#maxCellBlockSize, cellBlockSize);

			if (result.breakToken) {
				this.#cellBreakTokens.push(result.breakToken);
				this.#anyChildBroke = true;
				if (result.breakToken.continuesOwnBox) {
					this.#anyChildBrokeInFlow = true;
					this.#breakScore = Math.max(
						this.#breakScore,
						hasOnlyForcedInFlowBreaks(result.breakToken)
							? BreakScore.PERFECT
							: result.breakScore ?? BreakScore.PERFECT,
					);
				}
			} else {
				// Placeholder — resolved below if any sibling broke
				this.#cellBreakTokens.push(null);
			}
		}

		this.#takeMeasuredSize();
	}

	/**
	 * Cells spanning several rows need only those rows together to hold them
	 * (CSS 2.1 §17.5.3). The browser has shared their height among the rows, so
	 * a whole row takes its measured size, which its own cells can still exceed.
	 *
	 * So does a row with collapsed borders. Its cells take half of the widest
	 * border meeting at each edge (CSS 2.1 §17.6.2), which their computed
	 * borders do not tell.
	 */
	#takeMeasuredSize() {
		const { joiningCells, styleMap } = this.#node;
		const isCollapsed = styleMap?.get("border-collapse")?.value === "collapse";
		if (this.#breakToken?.consumedBlockSize || this.#anyChildBroke) return;
		// The measured size still includes content a handler took out.
		if (this.#removedCells.length > 0 || this.#cellFragments.some(hasHandlerLayout)) return;
		// CSS 2.1 §17.5.3: a row is at least as tall as its own `height`.
		this.#maxCellBlockSize = Math.max(this.#maxCellBlockSize, this.#node.computedBlockSize());
		if ((!isCollapsed && !joiningCells?.size) || this.#breakToken) return;
		const ownSizes = this.#cellFragments
			.filter((fragment) => !isCollapsed && !joiningCells.has(fragment.node))
			.map((fragment) => fragment.blockSize);
		this.#maxCellBlockSize = Math.max(this.#node.blockSize, ...ownSizes);
	}

	#fillCompletedCellTokens(cells) {
		for (let i = 0; i < this.#cellBreakTokens.length; i++) {
			if (this.#cellBreakTokens[i] === null) {
				const doneToken = new BlockBreakToken(cells[i]);
				doneToken.isAtBlockEnd = true;
				doneToken.hasSeenAllChildren = true;
				this.#cellBreakTokens[i] = doneToken;
			}
		}
	}

	#buildOutput() {
		const fragment = new Fragment(this.#node, this.#maxCellBlockSize, this.#cellFragments);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;
		fragment.removedChildren = this.#removedCells;
		fragment.hasFixedBlockSize = this.#node.computedBlockSize() > 0;

		if (this.#anyChildBroke) {
			const rowToken = new BlockBreakToken(this.#node);
			// Every cell at its block-end leaves the row's own extent complete:
			// it continues only to carry their parallel flows (§2.1).
			rowToken.isAtBlockEnd = !this.#anyChildBrokeInFlow;
			rowToken.consumedBlockSize =
				(this.#breakToken?.consumedBlockSize || 0) + this.#maxCellBlockSize;
			rowToken.sequenceNumber = (this.#breakToken?.sequenceNumber ?? -1) + 1;
			rowToken.childBreakTokens = this.#cellBreakTokens;
			rowToken.hasSeenAllChildren = true;
			rowToken.algorithmData = { type: ALGORITHM_TABLE_ROW };
			fragment.breakToken = rowToken;
		}

		const breakScore = this.#anyChildBrokeInFlow && !hasOnlyForcedInFlowBreaks(fragment.breakToken)
			? applyBreakInsideAvoid(
					this.#node,
					this.#breakScore,
					this.#constraintSpace.fragmentationType,
				)
			: BreakScore.PERFECT;
		return { fragment, breakToken: fragment.breakToken || null, breakScore };
	}
}

/**
 * The minimum a cell's `height` and `min-height` set, without its content.
 *
 * @param {LayoutNode} cell
 * @returns {number} CSS pixels, border-box
 */
function specifiedMinimum(cell) {
	const { specified, min } = cell.blockSizeLimits();
	return Math.max(specified ?? 0, min);
}
