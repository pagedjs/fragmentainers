import { applyBreakInsideAvoid, BreakScore } from "../fragmentation/break-scoring.js";
import { BlockBreakToken, isAvoidBreakValue, resumedSpanner } from "../fragmentation/tokens.js";
import { ConstraintSpace } from "../fragmentation/constraint-space.js";
import { Fragment } from "../fragmentation/fragment.js";
import { FlowThreadNode } from "../layout/flow-thread-node.js";
import { isClippedAway } from "../layout/layout-helpers.js";
import { LayoutRequest } from "../layout/layout-request.js";
import { BOX_DECORATION_CLONE } from "../layout/layout-node.js";
import { toPx } from "../styles/css-values.js";
import { FRAGMENTATION_COLUMN, FRAGMENTATION_NONE } from "../fragmentation/constraint-space.js";

/** @import { LayoutNode } from "../layout/layout-node-base.js" */

export const ALGORITHM_MULTICOL = "MulticolData";

/**
 * CSS Multicol §3 pseudo-algorithm.
 * Resolves used column count and width from CSS properties and container width.
 *
 * @param {number} U - Container's content box inline-size
 * @param {number|null} specifiedWidth - column-width value (null = auto)
 * @param {number|null} specifiedCount - column-count value (null = auto)
 * @param {number} gap - column-gap value in px
 * @returns {{ count: number, width: number }}
 */
export function resolveColumnDimensions(U, specifiedWidth, specifiedCount, gap) {
	// Both auto → single column
	if (specifiedWidth == null && specifiedCount == null) {
		return { count: 1, width: U };
	}

	let N, W;

	if (specifiedWidth != null && specifiedCount == null) {
		// Only column-width specified — width is a minimum
		N = Math.max(1, Math.floor((U + gap) / (specifiedWidth + gap)));
		W = (U - (N - 1) * gap) / N;
	} else if (specifiedWidth == null && specifiedCount != null) {
		// Only column-count specified
		N = specifiedCount;
		W = Math.max(0, (U - (N - 1) * gap) / N);
	} else {
		// Both specified — column-count acts as maximum
		N = Math.min(specifiedCount, Math.max(1, Math.floor((U + gap) / (specifiedWidth + gap))));
		W = (U - (N - 1) * gap) / N;
	}

	return { count: N, width: W };
}

/**
 * Multicol container layout algorithm.
 *
 * Resolves column dimensions, creates an anonymous flow thread,
 * and runs a column loop where each iteration is a column fragmentainer.
 * Mirrors Chromium's NGColumnLayoutAlgorithm.
 *
 * @returns {MulticolAlgorithm} Multicol container layout algorithm
 */
export class MulticolAlgorithm {
	#node;
	#constraintSpace;
	#breakToken;

	// Resolved during #setup, consumed in layoutColumnLoop and #buildOutput
	#count;
	#width;
	#gap;
	#contentInlineSize;
	#boxStart;
	#boxEnd;
	#isClone;
	#contentHeight;
	#isOverflow;
	#endsHere;
	#remainingExtent;
	#columnHeight;
	#columnCS;
	#flowThread;

	// Cross-iteration state (collected during the column loop, consumed in output)
	#columnFragments = [];
	#contentToken;
	#rowsHeight = 0;
	#rowStarts = [];

	/**
	 * @param {LayoutNode} node - Multicol container to lay out
	 * @param {ConstraintSpace} constraintSpace - Available fragmentainer space
	 * @param {BlockBreakToken|null} breakToken - Previous multicol continuation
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
		this.#setup();
		if (!this.#breakToken?.hasSeenAllChildren) yield* this.layoutColumnLoop();
		return this.#buildOutput();
	}

	#setup() {
		this.#node.measureAsOneColumn();
		const { inlineStart, inlineEnd, blockStart, blockEnd } = this.#node.edges;
		const containerInlineSize = this.#node.inlineSize - inlineStart - inlineEnd;
		this.#node.measureSpanners(containerInlineSize);
		this.#contentInlineSize = containerInlineSize;
		const { styleMap } = this.#node;
		// CSS Align 3 §8.1: `normal` is 1em in a multicol container.
		this.#gap =
			toPx(styleMap.get("column-gap"), { percentBase: containerInlineSize }) ??
			toPx(styleMap.get("font-size"));

		// Resolve column count and width (CSS Multicol §3)
		const { count, width } = resolveColumnDimensions(
			containerInlineSize,
			this.#node.columnWidth,
			this.#node.columnCount,
			this.#gap,
		);
		this.#count = count;
		this.#width = width;

		// Determine column height from available block space
		this.#isClone = this.#node.boxDecorationBreak === BOX_DECORATION_CLONE;
		this.#isOverflow = !!this.#breakToken?.continuesAsOverflow;
		const consumed = this.#breakToken?.consumedBlockSize ?? 0;
		this.#boxStart = !this.#isOverflow && (this.#isClone || !consumed) ? blockStart : 0;
		this.#boxEnd = this.#isOverflow ? 0 : blockEnd;
		const { availableBlockSize, blockOffsetInFragmentainer, isAtFragmentainerStart, fragmentationType } =
			this.#constraintSpace;
		const { specified, min, max } = this.#node.blockSizeLimits();
		const limit = Math.max(min, Math.min(specified ?? Infinity, max)) - consumed;
		this.#remainingExtent = specified === null ? min - consumed : limit;
		this.#endsHere = !this.#isOverflow && fragmentationType !== FRAGMENTATION_NONE && limit <= availableBlockSize;
		this.#contentHeight = Math.max(0, (this.#endsHere ? limit : availableBlockSize) - this.#boxStart - this.#boxEnd);

		// Build column constraint space
		const columnOffset = isAtFragmentainerStart ? 0 : blockOffsetInFragmentainer;
		this.#columnCS = new ConstraintSpace({
			availableInlineSize: this.#width,
			availableBlockSize: this.#contentHeight,
			fragmentainerBlockSize: columnOffset + this.#contentHeight,
			blockOffsetInFragmentainer: columnOffset,
			fragmentationType: FRAGMENTATION_COLUMN,
			// Where the box ends, the next page has more room, as it has below content.
			fragmentainerContentStart: columnOffset === 0 && (this.#endsHere || !isAtFragmentainerStart) ? -0.01 : 0,
			isNewFormattingContext: true,
		});

		// Create anonymous flow thread (Chromium pattern — avoids recursion)
		this.#flowThread = new FlowThreadNode(this.#node);

		// Resume content token from previous outer fragmentainer
		this.#contentToken = this.#breakToken?.childBreakTokens?.[0] ?? null;
	}

	*layoutColumnLoop() {
		const { blockOffsetInFragmentainer } = this.#columnCS;
		let spanner;
		do {
			spanner = this.#spannerAt(this.#contentToken);
			const lastColumnHeight = this.#columnHeight;
			this.#columnHeight = this.#contentHeight - this.#rowsHeight;
			this.#columnCS.blockOffsetInFragmentainer = blockOffsetInFragmentainer + this.#rowsHeight;
			this.#columnCS.isAtFragmentainerStart &&= this.#rowsHeight === 0;
			// CSS Fragmentation §5.2: margins at the start of a row are only
			// truncated when it starts a fragmentainer.
			const rowBreak = this.#rowsHeight > 0 ? this.#contentToken.childBreakTokens.at(-1) : null;
			if (rowBreak) rowBreak.isForcedBreak = true;
			const row = spanner ? yield* this.#layoutSpanner() : yield* this.#layoutColumns();
			const isWhole = isAvoidBreakValue(spanner?.breakInside, this.#constraintSpace.fragmentationType);
			if (rowBreak && (row.tallest === 0 || isWhole) && !this.#isRowDone(row, spanner)) {
				if (isWhole) this.#node.context.handlers.discardLayout(spanner);
				rowBreak.isForcedBreak = false;
				this.#columnHeight = lastColumnHeight;
				break;
			}
			for (const fragment of row.fragments) fragment.blockSize = row.tallest;
			this.#rowStarts.push(this.#columnFragments.length);
			this.#columnFragments.push(...row.fragments);
			this.#contentToken = row.breakToken;
			this.#rowsHeight += row.tallest;
		} while (this.#contentToken !== null && this.#continuesBelow(spanner));
	}

	/** Whether what follows a row goes below it, and not on the next page. */
	#continuesBelow(spanner) {
		const next = this.#spannerAt(this.#contentToken);
		return next !== spanner && (next === null || next.breakBefore === "column");
	}

	/** Whether a row holds its spanner, or all the content up to the next one. */
	#isRowDone({ breakToken }, spanner = null) {
		return breakToken === null || this.#spannerAt(breakToken) !== spanner;
	}

	/** The spanner that content resumes at, or null when it resumes in columns. */
	#spannerAt(breakToken) {
		if (breakToken) return resumedSpanner(breakToken);
		const node = this.#flowThread.children.find((child) => child.isFloating || !child.isOutOfFlow);
		return node?.isColumnSpanner ? node : null;
	}

	*#layoutColumns() {
		const columns = yield* this.#fillColumns(this.#columnHeight);
		// CSS Multicol §7.1: only the last fragment is balanced, and what is
		// before a spanner always is.
		const isBalanced = this.#isRowDone(columns) &&
			(columns.breakToken !== null || this.#node.columnFill === "balance");
		if (this.#count > 1 && isBalanced) return yield* this.#balanceColumns(columns);
		// Columns that are filled one after the other take the full height as soon
		// as one is full.
		if (columns.fragments.length > 1 && columns.tallest > 0) {
			columns.tallest = Math.max(columns.tallest, this.#columnHeight);
		}
		return columns;
	}

	#layoutSpanner() {
		return this.#fillColumns(this.#columnHeight, 1, this.#contentInlineSize);
	}

	/**
	 * Lay out up to the used column count. What does not fit continues on the
	 * next outer fragmentainer.
	 *
	 * @param {number} columnHeight
	 * @param {number} [count]
	 * @param {number} [columnWidth]
	 * @returns {Generator<LayoutRequest, { fragments: Fragment[], breakToken: BlockBreakToken|null, tallest: number, breakScore: number }>}
	 */
	*#fillColumns(columnHeight, count = this.#count, columnWidth = this.#width) {
		const { blockOffsetInFragmentainer } = this.#columnCS;
		const space = new ConstraintSpace({
			...this.#columnCS,
			availableInlineSize: columnWidth,
			availableBlockSize: columnHeight,
			fragmentainerBlockSize: blockOffsetInFragmentainer + columnHeight,
		});
		const fragments = [];
		let breakToken = this.#contentToken;
		let breakScore = BreakScore.PERFECT;
		do {
			const result = yield new LayoutRequest(this.#flowThread, space, breakToken);
			fragments.push(result.fragment);
			breakToken = result.breakToken;
			breakScore = Math.max(breakScore, result.breakScore);
		} while (breakToken !== null && fragments.length < count && !this.#spannerAt(breakToken));
		// Chromium drops the margin of the last box where it leaves the column.
		const tallest = Math.max(...fragments.map(({ blockSize, childFragments }) => {
			const contentEnds = childFragments.map((child) => child.blockOffset + child.blockSize);
			return Math.min(blockSize, Math.max(columnHeight, ...contentEnds));
		}));
		return { fragments, breakToken, tallest, breakScore };
	}

	/**
	 * Find the smallest column height, to a pixel, that holds the same content
	 * without a worse break.
	 *
	 * @param {{ fragments: Fragment[], tallest: number, breakScore: number }} filled - The columns at full height
	 */
	*#balanceColumns(filled) {
		const { pushedFloats } = this.#node.context;
		const floatsPushed = [...pushedFloats];
		// As in Chromium, no lower than an even share of the content.
		let low = filled.fragments.reduce((sum, { blockSize }) => sum + blockSize, 0) / this.#count;
		let high = filled.tallest;
		let columnHeight = low;
		let columns, fits;
		do {
			this.#discardRow();
			columns = yield* this.#fillColumns(columnHeight);
			fits =
				this.#isRowDone(columns) &&
				columns.tallest <= columnHeight &&
				columns.breakScore <= filled.breakScore &&
				pushedFloats.size === floatsPushed.length;
			if (fits) {
				this.#columnHeight = columnHeight;
				high = columns.tallest;
			} else {
				low = columnHeight;
			}
			pushedFloats.clear();
			for (const float of floatsPushed) pushedFloats.add(float);
			columnHeight = (low + high) / 2;
		} while (high - low > 1);
		if (fits) return columns;
		this.#discardRow();
		return yield* this.#fillColumns(this.#columnHeight);
	}

	#discardRow() {
		const { children } = this.#flowThread;
		const first = this.#contentToken ? children.indexOf(this.#contentToken.childBreakTokens[0]?.node) : 0;
		for (const child of children.slice(first)) this.#node.context.handlers.discardLayout(child);
	}

	#buildMulticolBreakToken(multicolBlockSize) {
		const token = new BlockBreakToken(this.#node);
		token.consumedBlockSize = (this.#breakToken?.consumedBlockSize || 0) + multicolBlockSize;
		token.sequenceNumber = (this.#breakToken?.sequenceNumber ?? -1) + 1;
		token.childBreakTokens = this.#contentToken ? [this.#contentToken] : [];
		token.hasSeenAllChildren = this.#contentToken === null;
		token.isAtBlockEnd = this.#isOverflow || this.#endsHere;
		token.algorithmData = {
			type: ALGORITHM_MULTICOL,
			columnCount: this.#count,
			columnWidth: this.#width,
			columnGap: this.#gap,
		};
		return token;
	}

	#buildOutput() {
		const isDone = this.#contentToken === null;
		const hasBoxEnd = isDone || this.#endsHere;
		const isFull = !isDone && (this.#rowsHeight > 0 || this.#endsHere);
		let multicolBlockSize = isFull ? Math.max(this.#rowsHeight, this.#contentHeight) : this.#rowsHeight;
		// With nothing placed, the whole box moves on to the next fragmentainer.
		if (multicolBlockSize > 0 || hasBoxEnd) {
			multicolBlockSize += this.#boxStart;
			if (this.#isClone || hasBoxEnd) multicolBlockSize += this.#boxEnd;
		}

		const { availableBlockSize } = this.#constraintSpace;
		if (this.#isOverflow) multicolBlockSize = 0;
		else if (isDone) {
			multicolBlockSize = Math.max(multicolBlockSize, Math.min(this.#remainingExtent, availableBlockSize));
		}

		const fragment = new Fragment(this.#node, multicolBlockSize, this.#columnFragments);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;
		fragment.multicolData = {
			columnWidth: this.#width,
			columnGap: this.#gap,
			columnCount: this.#count,
			columnHeight: this.#columnHeight,
			rowStarts: this.#rowStarts,
		};

		// Break token if content remains and we're in an outer fragmentation context
		// (stub: emitted but nested column-in-page re-resolution not yet handled)
		const isSplit = !isDone || this.#remainingExtent > availableBlockSize;
		if (isSplit && this.#constraintSpace.fragmentationType !== FRAGMENTATION_NONE) {
			const token = this.#buildMulticolBreakToken(multicolBlockSize);
			if (!isClippedAway(token)) fragment.breakToken = token;
		}

		const breakScore = fragment.breakToken
			? applyBreakInsideAvoid(this.#node, BreakScore.PERFECT, this.#constraintSpace.fragmentationType)
			: BreakScore.PERFECT;
		return { fragment, breakToken: fragment.breakToken || null, breakScore };
	}
}
