import { BlockBreakToken, findChildBreakToken } from "../fragmentation/tokens.js";
import {
	ConstraintSpace,
	FRAGMENTATION_NONE,
} from "../fragmentation/constraint-space.js";
import { Fragment } from "../fragmentation/fragment.js";
import { applyBreakInsideAvoid, BreakScore } from "../fragmentation/break-scoring.js";
import { FlowThreadNode } from "../layout/flow-thread-node.js";
import { layoutItem, LayoutRequest } from "../layout/layout-request.js";

/** @import { EarlyBreak } from "../fragmentation/break-scoring.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

export const ALGORITHM_FLEX = "FlexData";
export const ALGORITHM_FLEX_LINE = "FlexLineData";

/**
 * Flex container layout algorithm.
 *
 * Row direction: items within a flex line are parallel flows (same
 * pattern as table-row). Multi-line flex stacks lines in the block
 * direction with breaks between lines.
 *
 * Column direction: items are sequential in the block direction,
 * delegated to a flow thread (same Chromium pattern as multicol).
 *
 * @returns {FlexAlgorithm} Flex container layout algorithm
 */
export class FlexAlgorithm {
	#node;
	#constraintSpace;
	#breakToken;

	// Row-direction cross-iteration state
	#lineFragments = [];
	#blockOffset = 0;
	#startLine = 0;
	#containerBreakToken = null;
	#breakScore = BreakScore.PERFECT;
	#earlyBreakTarget = null;

	// Class A break scoring (earlyBreakTarget) is only implemented by
	// BlockContainerAlgorithm — flex breaks at flex-line boundaries only.
	// The target is forwarded to descendants so a nested block can honor it.
	/**
	 * @param {LayoutNode} node - Flex container to lay out
	 * @param {ConstraintSpace} constraintSpace - Available fragmentainer space
	 * @param {BlockBreakToken|null} breakToken - Previous flex continuation
	 * @param {EarlyBreak|null} [earlyBreakTarget] - Descendant retry target
	 */
	constructor(node, constraintSpace, breakToken, earlyBreakTarget = null) {
		this.#node = node;
		this.#constraintSpace = constraintSpace;
		this.#breakToken = breakToken;
		this.#earlyBreakTarget = earlyBreakTarget;
		if (breakToken?.algorithmData?.type === ALGORITHM_FLEX) {
			this.#startLine = breakToken.algorithmData.flexLineIndex;
		}
	}

	get node() {
		return this.#node;
	}

	*layout() {
		const isRowDirection =
			this.#node.flexDirection === "row" || this.#node.flexDirection === "row-reverse";
		if (!isRowDirection) return yield* this.layoutColumnFlow();
		if (this.#node.children.length === 0) return this.#emptyOutput();

		const flexLines = groupFlexLines(
			this.#node.children,
			this.#node.flexWrap,
			this.#constraintSpace,
			this.#node.columnGap ?? 0,
		);
		yield* this.layoutRowLines(flexLines);
		return this.#buildOutput();
	}

	#emptyOutput() {
		const fragment = new Fragment(this.#node, 0);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;
		return { fragment, breakToken: null };
	}

	*layoutRowLines(flexLines) {
		const rowGap = this.#node.rowGap ?? 0;
		for (let lineIdx = this.#startLine; lineIdx < flexLines.length; lineIdx++) {
			const lineItems = flexLines[lineIdx];

			// The container token nests the broken line's per-item tokens under a
			// single line wrapper (childBreakTokens[0]); only the resumed line has
			// saved item tokens, so later lines start fresh.
			const lineBreakToken =
				lineIdx === this.#startLine ? (this.#breakToken?.childBreakTokens?.[0] ?? null) : null;

			// Lay out this flex line as parallel flows (table-row pattern)
			const lineResult = yield* this.layoutFlexLine(lineItems, this.#blockOffset, lineBreakToken);

			if (this.#blockOffset > 0 && lineResult.breakScore > BreakScore.PERFECT) {
				for (const item of lineItems) this.#node.context.handlers.discardLayout(item);
				this.#blockOffset -= rowGap;
				this.#containerBreakToken = this.#buildContainerBreakTokenForLine(lineIdx, [], lineItems[0]);
				break;
			}

			this.#lineFragments.push(lineResult.fragment);
			this.#blockOffset += lineResult.fragment.blockSize;

			if (lineResult.anyBroke) {
				this.#breakScore = lineResult.breakScore;
				this.#containerBreakToken = this.#buildContainerBreakTokenForLine(
					lineIdx,
					lineResult.breakToken ? [lineResult.breakToken] : [],
				);
				break;
			}

			if (lineIdx + 1 >= flexLines.length) break;

			// Class A break between flex lines: if next line doesn't fit, bail.
			// The gutter is suppressed at the break, as between grid tracks
			// (CSS Grid 2 §11.1).
			if (
				this.#constraintSpace.fragmentationType !== FRAGMENTATION_NONE &&
				this.#blockOffset + rowGap >=
					this.#constraintSpace.fragmentainerBlockSize -
						this.#constraintSpace.blockOffsetInFragmentainer
			) {
				this.#containerBreakToken = this.#buildContainerBreakTokenForLine(
					lineIdx + 1,
					[],
					flexLines[lineIdx + 1][0],
				);
				break;
			}
			this.#blockOffset += rowGap;
		}
	}

	*layoutFlexLine(lineItems, blockOffset, lineBreakToken = null) {
		const itemFragments = [];
		const itemBreakTokens = [];
		const removedItems = [];
		let maxItemBlockSize = 0;
		let anyBroke = false;
		let anyBrokeInFlow = false;
		let breakScore = BreakScore.PERFECT;

		const itemCount = lineItems.length;
		const itemInlineSize = this.#constraintSpace.availableInlineSize / itemCount;

		for (let i = 0; i < itemCount; i++) {
			const item = lineItems[i];
			const itemBreakToken = findChildBreakToken(lineBreakToken, item);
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
				fragmentationType: this.#constraintSpace.fragmentationType,
			});

			const result = yield* layoutItem(item, itemConstraint, itemBreakToken, this.#earlyBreakTarget);
			if (!result.fragment) {
				removedItems.push(item);
				itemBreakTokens.push(result.breakToken && BlockBreakToken.createDeferred(result.breakToken));
				if (result.breakToken) anyBroke = anyBrokeInFlow = true;
				continue;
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
				if (result.breakToken.continuesOwnBox) {
					anyBrokeInFlow = true;
					const itemScore = result.breakScore ??
						applyBreakInsideAvoid(item, BreakScore.PERFECT, this.#constraintSpace.fragmentationType);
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
					const doneToken = new BlockBreakToken(lineItems[i]);
					doneToken.isAtBlockEnd = true;
					doneToken.hasSeenAllChildren = true;
					itemBreakTokens[i] = doneToken;
				}
			}
		}

		const lineFragment = new Fragment(this.#node, maxItemBlockSize, itemFragments);
		lineFragment.inlineSize = this.#constraintSpace.availableInlineSize;
		lineFragment.removedChildren = removedItems;

		let lineToken = null;
		if (anyBroke) {
			lineToken = new BlockBreakToken(this.#node);
			// Every item at its block-end leaves the line's own extent complete:
			// it continues only to carry their parallel flows (§2.1).
			lineToken.isAtBlockEnd = !anyBrokeInFlow;
			lineToken.childBreakTokens = itemBreakTokens;
			lineToken.hasSeenAllChildren = true;
			lineToken.algorithmData = { type: ALGORITHM_FLEX_LINE };
		}

		return { fragment: lineFragment, breakToken: lineToken, anyBroke, breakScore };
	}

	*layoutColumnFlow() {
		const flowThread = new FlowThreadNode(this.#node);

		const contentToken = this.#breakToken?.childBreakTokens?.[0] ?? null;
		const result = yield new LayoutRequest(
			flowThread,
			this.#constraintSpace,
			contentToken,
			this.#earlyBreakTarget,
		);

		const fragment = new Fragment(
			this.#node,
			result.fragment.blockSize,
			result.fragment.childFragments,
		);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;

		if (result.breakToken) {
			const containerToken = new BlockBreakToken(this.#node);
			containerToken.consumedBlockSize =
				(this.#breakToken?.consumedBlockSize || 0) + result.fragment.blockSize;
			containerToken.sequenceNumber = (this.#breakToken?.sequenceNumber ?? -1) + 1;
			containerToken.childBreakTokens = [result.breakToken];
			containerToken.hasSeenAllChildren = false;
			containerToken.algorithmData = { type: ALGORITHM_FLEX, flexLineIndex: 0, resumeItem: null };
			fragment.breakToken = containerToken;
		}

		return { fragment, breakToken: fragment.breakToken || null };
	}

	/**
	 * @param {number} flexLineIndex - Line the container resumes at
	 * @param {BlockBreakToken[]} childBreakTokens - The broken line's token, if it broke inside
	 * @param {LayoutNode|null} [resumeItem] - First item of the resume line
	 *   when no item of it has a token: the break fell between two lines, and
	 *   an index alone does not say where in the source layout resumes.
	 * @returns {BlockBreakToken}
	 */
	#buildContainerBreakTokenForLine(flexLineIndex, childBreakTokens, resumeItem = null) {
		const token = new BlockBreakToken(this.#node);
		token.consumedBlockSize = (this.#breakToken?.consumedBlockSize || 0) + this.#blockOffset;
		token.sequenceNumber = (this.#breakToken?.sequenceNumber ?? -1) + 1;
		token.childBreakTokens = childBreakTokens;
		token.hasSeenAllChildren = false;
		token.algorithmData = {
			type: ALGORITHM_FLEX,
			flexLineIndex,
			resumeItem,
		};
		return token;
	}

	#buildOutput() {
		const fragment = new Fragment(this.#node, this.#blockOffset, this.#lineFragments);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;
		if (this.#containerBreakToken) fragment.breakToken = this.#containerBreakToken;
		const { fragmentationType } = this.#constraintSpace;
		const breakScore = applyBreakInsideAvoid(this.#node, this.#breakScore, fragmentationType);
		return { fragment, breakToken: fragment.breakToken || null, breakScore };
	}
}

/**
 * Group flex children into lines.
 * For nowrap: all items on one line.
 * For wrap: split when cumulative inline size exceeds available space.
 */
function groupFlexLines(children, flexWrap, constraintSpace, gap) {
	if (flexWrap === "nowrap") {
		return [children];
	}

	// Wrap when an item's used inline size (plus the column gap before it)
	// overflows the line. Item widths come from the browser layout, so this
	// reproduces native flex wrapping. A small tolerance absorbs sub-pixel
	// rounding so an exactly-fitting line is not split.
	const lines = [];
	let currentLine = [];
	let currentWidth = 0;
	const available = constraintSpace.availableInlineSize;

	for (const child of children) {
		const itemWidth = child.inlineSize ?? available / children.length;
		const cumulative = currentLine.length > 0 ? currentWidth + gap + itemWidth : itemWidth;
		if (currentLine.length > 0 && cumulative > available + 0.5) {
			lines.push(currentLine);
			currentLine = [child];
			currentWidth = itemWidth;
		} else {
			currentLine.push(child);
			currentWidth = cumulative;
		}
	}

	if (currentLine.length > 0) lines.push(currentLine);
	return lines;
}
