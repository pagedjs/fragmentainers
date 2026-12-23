import { BlockBreakToken } from "../fragmentation/tokens.js";
import { ConstraintSpace } from "../fragmentation/constraint-space.js";
import { Fragment } from "../fragmentation/fragment.js";
import { FlowThreadNode } from "../layout/flow-thread-node.js";
import { LayoutRequest } from "../layout/layout-request.js";
import { BOX_DECORATION_CLONE } from "../layout/layout-node.js";
import { toPx } from "../styles/css-values.js";
import { FRAGMENTATION_COLUMN, FRAGMENTATION_NONE } from "../fragmentation/constraint-space.js";

/** @import { EarlyBreak } from "../fragmentation/break-scoring.js" */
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
	#boxStart;
	#boxEnd;
	#isClone;
	#columnHeight;
	#columnCS;
	#flowThread;

	// Cross-iteration state (collected during the column loop, consumed in output)
	#columnFragments = [];
	#contentToken;
	#earlyBreakTarget = null;

	// Class A break scoring (earlyBreakTarget) is only implemented by
	// BlockContainerAlgorithm — multicol fragments at column boundaries only.
	// The target is forwarded to descendants so a nested block can honor it.
	/**
	 * @param {LayoutNode} node - Multicol container to lay out
	 * @param {ConstraintSpace} constraintSpace - Available fragmentainer space
	 * @param {BlockBreakToken|null} breakToken - Previous multicol continuation
	 * @param {EarlyBreak|null} [earlyBreakTarget] - Descendant retry target
	 */
	constructor(node, constraintSpace, breakToken, earlyBreakTarget = null) {
		this.#node = node;
		this.#constraintSpace = constraintSpace;
		this.#breakToken = breakToken;
		this.#earlyBreakTarget = earlyBreakTarget;
	}

	get node() {
		return this.#node;
	}

	*layout() {
		this.#setup();
		yield* this.layoutColumnLoop();
		return this.#buildOutput();
	}

	#setup() {
		this.#node.measureAsOneColumn();
		const { inlineStart, inlineEnd, blockStart, blockEnd } = this.#node.edges;
		const containerInlineSize = this.#node.inlineSize - inlineStart - inlineEnd;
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
		this.#boxStart = this.#isClone || !this.#breakToken?.consumedBlockSize ? blockStart : 0;
		this.#boxEnd = blockEnd;
		const { availableBlockSize, blockOffsetInFragmentainer, isAtFragmentainerStart } =
			this.#constraintSpace;
		this.#columnHeight = Math.max(0, availableBlockSize - this.#boxStart - this.#boxEnd);

		// Build column constraint space
		const columnOffset = isAtFragmentainerStart ? 0 : blockOffsetInFragmentainer;
		this.#columnCS = new ConstraintSpace({
			availableInlineSize: this.#width,
			availableBlockSize: this.#columnHeight,
			fragmentainerBlockSize: columnOffset + this.#columnHeight,
			blockOffsetInFragmentainer: columnOffset,
			fragmentationType: FRAGMENTATION_COLUMN,
			isNewFormattingContext: true,
		});

		// Create anonymous flow thread (Chromium pattern — avoids recursion)
		this.#flowThread = new FlowThreadNode(this.#node);

		// Resume content token from previous outer fragmentainer
		this.#contentToken = this.#breakToken?.childBreakTokens?.[0] ?? null;
	}

	*layoutColumnLoop() {
		do {
			const result = yield new LayoutRequest(
				this.#flowThread,
				this.#columnCS,
				this.#contentToken,
				this.#earlyBreakTarget,
			);

			this.#columnFragments.push(result.fragment);
			this.#contentToken = result.breakToken;

			// Cap at the used column count in both fill modes. Overflow content
			// continues on the next outer fragmentainer via the multicol break
			// token rather than spilling into unbounded extra columns.
			// column-fill: balance height-balancing is not modeled here.
			if (this.#columnFragments.length >= this.#count) {
				break;
			}
		} while (this.#contentToken !== null);
	}

	#buildMulticolBreakToken(multicolBlockSize) {
		const token = new BlockBreakToken(this.#node);
		token.consumedBlockSize = (this.#breakToken?.consumedBlockSize || 0) + multicolBlockSize;
		token.sequenceNumber = (this.#breakToken?.sequenceNumber ?? -1) + 1;
		token.childBreakTokens = [this.#contentToken];
		token.hasSeenAllChildren = false;
		token.algorithmData = {
			type: ALGORITHM_MULTICOL,
			columnCount: this.#count,
			columnWidth: this.#width,
			columnGap: this.#gap,
		};
		return token;
	}

	#buildOutput() {
		// Size to the tallest column, not the full available block space. When
		// the columns overflow (content remains), the filled columns already
		// equal the column height, so the multicol fills the fragmentainer; when
		// the content is short, the multicol only occupies what it uses.
		let multicolBlockSize = Math.max(...this.#columnFragments.map((f) => f.blockSize), 0);
		// With nothing placed, the whole box moves on to the next fragmentainer.
		if (multicolBlockSize > 0 || this.#contentToken === null) {
			multicolBlockSize += this.#boxStart;
			if (this.#isClone || this.#contentToken === null) multicolBlockSize += this.#boxEnd;
		}

		if (this.#contentToken === null) {
			const min = this.#node.blockSizeLimits().min - (this.#breakToken?.consumedBlockSize ?? 0);
			const { availableBlockSize } = this.#constraintSpace;
			multicolBlockSize = Math.max(multicolBlockSize, Math.min(min, availableBlockSize));
		}

		const fragment = new Fragment(this.#node, multicolBlockSize, this.#columnFragments);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;
		fragment.multicolData = {
			columnWidth: this.#width,
			columnGap: this.#gap,
			columnCount: this.#count,
			columnHeight: this.#columnHeight,
		};

		// Break token if content remains and we're in an outer fragmentation context
		// (stub: emitted but nested column-in-page re-resolution not yet handled)
		if (
			this.#contentToken !== null &&
			this.#constraintSpace.fragmentationType !== FRAGMENTATION_NONE
		) {
			fragment.breakToken = this.#buildMulticolBreakToken(multicolBlockSize);
		}

		return { fragment, breakToken: fragment.breakToken || null };
	}
}
