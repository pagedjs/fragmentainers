import { BlockBreakToken, findChildBreakToken } from "../fragmentation/tokens.js";
import {
	ConstraintSpace,
	FRAGMENTATION_NONE,
} from "../fragmentation/constraint-space.js";
import { Fragment } from "../fragmentation/fragment.js";
import { applyBreakInsideAvoid, BreakScore } from "../fragmentation/break-scoring.js";
import { FlowThreadNode } from "../layout/flow-thread-node.js";
import { layoutItem, LayoutRequest } from "../layout/layout-request.js";
import { BlockContainerAlgorithm } from "./block-container.js";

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
	#absoluteBreakTokens = [];
	#blockOffset = 0;
	#startLine = 0;
	#containerBreakToken = null;
	#breakScore = BreakScore.PERFECT;
	#earlyBreakTarget = null;
	#boxStart = 0;
	#boxEnd = 0;
	#hasSeenAllChildren = true;
	#isAtBlockEnd = false;
	#hasFixedBlockSize = false;
	#needsBlockClip = false;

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
		this.#boxStart = (node.paddingBlockStart || 0) + (node.borderBlockStart || 0);
		this.#boxEnd = (node.paddingBlockEnd || 0) + (node.borderBlockEnd || 0);
		if (breakToken?.continuesAsOverflow) {
			// Past the box's block-end (CSS Fragmentation §2.1): no decorations
			// or extent of its own; continuing descendants are overflow.
			this.#isAtBlockEnd = true;
			this.#boxStart = 0;
			this.#boxEnd = 0;
		} else if (!breakToken?.consumedBlockSize) {
			this.#blockOffset = this.#boxStart;
		}
	}

	get node() {
		return this.#node;
	}

	*layout() {
		const isRowDirection =
			this.#node.flexDirection === "row" || this.#node.flexDirection === "row-reverse";
		if (!isRowDirection) return yield* this.layoutColumnFlow();
		const token = this.#breakToken;
		const hasOnlyOwnExtent = token?.hasSeenAllChildren && token.childBreakTokens.length === 0;
		if (this.#node.children.length === 0 || token?.isComplete || hasOnlyOwnExtent) {
			return yield* new BlockContainerAlgorithm(this.#node, this.#constraintSpace, token).layout();
		}

		const flexLines = groupFlexLines(
			this.#node.children,
			this.#node.flexWrap,
			this.#constraintSpace,
			this.#node.columnGap ?? 0,
		);
		yield* this.layoutRowLines(flexLines);
		return this.#buildOutput();
	}

	*layoutRowLines(flexLines) {
		yield* this.#resumeAbsoluteChildren();
		const rowGap = this.#node.rowGap ?? 0;
		for (let lineIdx = this.#startLine; lineIdx < flexLines.length; lineIdx++) {
			const lineItems = flexLines[lineIdx];

			// The container token nests the broken line's per-item tokens under a
			// single line wrapper; only the resumed line has saved item tokens, so
			// later lines start fresh.
			const lineBreakToken =
				lineIdx === this.#startLine
					? (this.#breakToken?.childBreakTokens?.find(
							(token) => token.algorithmData?.type === ALGORITHM_FLEX_LINE,
						) ?? null)
					: null;

			// Lay out this flex line as parallel flows (table-row pattern)
			const absBefore = this.#absoluteBreakTokens.length;
			const lineResult = yield* this.layoutFlexLine(lineItems, this.#blockOffset, lineBreakToken);

			if (
				this.#lineFragments.some((fragment) => !fragment.isAbsolute) &&
				lineResult.breakScore > BreakScore.PERFECT
			) {
				for (const item of lineItems) this.#node.context.handlers.discardLayout(item);
				this.#absoluteBreakTokens.length = absBefore;
				this.#blockOffset -= rowGap;
				this.#hasSeenAllChildren = false;
				this.#containerBreakToken = this.#buildContainerBreakTokenForLine(lineIdx, [], lineItems[0]);
				break;
			}

			this.#lineFragments.push(lineResult.fragment);
			this.#blockOffset += lineResult.fragment.blockSize;

			if (lineResult.anyBroke) {
				this.#breakScore = lineResult.breakScore;
				this.#hasSeenAllChildren = lineIdx + 1 >= flexLines.length;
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
					this.#constraintSpace.availableBlockSize - this.#reservedBoxEnd()
			) {
				this.#hasSeenAllChildren = false;
				this.#containerBreakToken = this.#buildContainerBreakTokenForLine(
					lineIdx + 1,
					[],
					flexLines[lineIdx + 1][0],
				);
				break;
			}
			this.#blockOffset += rowGap;
		}

		if (this.#absoluteBreakTokens.length > 0) {
			if (this.#containerBreakToken) {
				this.#containerBreakToken.childBreakTokens.push(...this.#absoluteBreakTokens);
			} else {
				this.#containerBreakToken = this.#buildContainerBreakTokenForLine(
					flexLines.length,
					[...this.#absoluteBreakTokens],
				);
			}
		}
	}

	*#resumeAbsoluteChildren() {
		for (const token of this.#breakToken?.childBreakTokens ?? []) {
			if (!token.isAbsolute) continue;
			const item = token.node;
			const itemConstraint = new ConstraintSpace({
				availableInlineSize: item.inlineSize ?? this.#constraintSpace.availableInlineSize,
				availableBlockSize: this.#constraintSpace.availableBlockSize,
				fragmentainerBlockSize: this.#constraintSpace.fragmentainerBlockSize,
				blockOffsetInFragmentainer: this.#constraintSpace.blockOffsetInFragmentainer,
				containingBlockOffset: this.#constraintSpace.blockOffsetInFragmentainer,
				fragmentationType: this.#constraintSpace.fragmentationType,
			});
			const result = yield* layoutItem(item, itemConstraint, token, this.#earlyBreakTarget);
			if (!result.fragment) continue;
			result.fragment.isAbsolute = true;
			this.#lineFragments.push(result.fragment);
			if (result.breakToken) {
				result.breakToken.isAbsolute = true;
				this.#absoluteBreakTokens.push(result.breakToken);
			}
		}
	}

	#containingBlockOffset() {
		if (!this.#node.establishesAbsoluteContainingBlock) {
			return this.#constraintSpace.containingBlockOffset;
		}
		if (this.#isAtBlockEnd) return this.#constraintSpace.blockOffsetInFragmentainer;
		const borderStart = this.#breakToken?.consumedBlockSize ? 0 : this.#node.borderBlockStart || 0;
		return this.#constraintSpace.blockOffsetInFragmentainer + borderStart;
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
		const reservedBoxEnd = this.#reservedBoxEnd();

		for (let i = 0; i < itemCount; i++) {
			const item = lineItems[i];
			if (lineBreakToken && item.isAbsolutelyPositioned) {
				itemBreakTokens.push(null);
				continue;
			}
			const itemBreakToken = findChildBreakToken(lineBreakToken, item);
			const effectiveItemBreakToken = itemBreakToken?.isBreakBefore ? null : itemBreakToken;
			// Margins adjoining a break are truncated (CSS Fragmentation §5.2):
			// a resumed item has no start margin.
			const marginStart = effectiveItemBreakToken ? 0 : item.marginBlockStart || 0;

			const itemOffset =
				this.#constraintSpace.blockOffsetInFragmentainer + blockOffset + marginStart;
			const itemConstraint = new ConstraintSpace({
				availableInlineSize: item.inlineSize ?? itemInlineSize,
				availableBlockSize: Math.max(
					0,
					this.#constraintSpace.availableBlockSize - blockOffset - marginStart - reservedBoxEnd,
				),
				fragmentainerBlockSize: this.#constraintSpace.fragmentainerBlockSize,
				blockOffsetInFragmentainer: itemOffset,
				containingBlockOffset: this.#containingBlockOffset(),
				fragmentationType: this.#constraintSpace.fragmentationType,
				fragmentainerContentStart:
					this.#constraintSpace.isAtFragmentainerStart && this.#lineFragments.length === 0
						? itemOffset
						: this.#constraintSpace.fragmentainerContentStart,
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
			// An absolutely positioned child is not an item and takes no space (CSS Flexbox §4.1).
			if (item.isAbsolutelyPositioned) {
				result.fragment.isAbsolute = true;
				if (result.breakToken) {
					result.breakToken.isAbsolute = true;
					this.#absoluteBreakTokens.push(result.breakToken);
				}
				itemBreakTokens.push(null);
				continue;
			}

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
				if (itemBreakTokens[i] === null && !lineItems[i].isAbsolutelyPositioned) {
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
			lineToken.childBreakTokens = itemBreakTokens.filter(Boolean);
			lineToken.hasSeenAllChildren = true;
			lineToken.algorithmData = { type: ALGORITHM_FLEX_LINE };
		}

		return { fragment: lineFragment, breakToken: lineToken, anyBroke, breakScore };
	}

	*layoutColumnFlow() {
		const flowThread = new FlowThreadNode(this.#node);

		const contentToken = this.#breakToken?.childBreakTokens?.[0] ?? null;
		let space = this.#constraintSpace;
		if (this.#node.establishesAbsoluteContainingBlock) {
			space = Object.assign(new ConstraintSpace(), space, {
				containingBlockOffset: this.#containingBlockOffset(),
			});
		}
		const result = yield new LayoutRequest(
			flowThread,
			space,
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
			containerToken.hasSeenAllChildren = result.breakToken.hasSeenAllChildren;
			containerToken.isAtBlockEnd = result.breakToken.isAtBlockEnd;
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

	#usedBlockSize() {
		const { specified, min, max } = this.#node.blockSizeLimits();
		if (specified == null) return null;
		return Math.max(min, Math.min(specified, max));
	}

	#ownExtent() {
		const used = this.#usedBlockSize();
		if (used != null) return used;
		const { min } = this.#node.blockSizeLimits();
		return min > 0 ? min : null;
	}

	/**
	 * Block-end inset to reserve before placing a line. Once the container's
	 * fixed extent is filled, or insets alone fill the fragmentainer, reserve 0.
	 */
	#reservedBoxEnd() {
		if (this.#isAtBlockEnd || this.#boxEnd === 0) return 0;
		const { isAtFragmentainerStart, availableBlockSize } = this.#constraintSpace;
		const startInset = this.#breakToken?.consumedBlockSize ? 0 : this.#boxStart;
		if (isAtFragmentainerStart && startInset + this.#boxEnd >= availableBlockSize) return 0;
		const used = this.#usedBlockSize();
		if (used == null) return this.#boxEnd;
		const consumed = this.#breakToken?.consumedBlockSize || 0;
		const remaining = Math.max(0, used - consumed);
		return this.#blockOffset >= remaining ? 0 : this.#boxEnd;
	}

	#hasPlacedContent() {
		return this.#lineFragments.some(
			(line) => !line.isAbsolute && (line.blockSize > 0 || line.childFragments.some((f) => f.breakToken?.isAtBlockEnd)),
		);
	}

	#inFlowContentDone() {
		return (
			this.#hasSeenAllChildren &&
			(!this.#containerBreakToken ||
				!this.#containerBreakToken.childBreakTokens.some((t) => t.continuesInFlow))
		);
	}

	/**
	 * Resolve `#blockOffset` against `height`, `min-height`, and `max-height`
	 * (CSS2 §10.7, CSS Fragmentation §2.1 & §5.3).
	 *
	 * @param {boolean} contentDone - Whether all in-flow lines completed
	 * @returns {boolean} Whether this box broke inside its own remaining extent
	 */
	#applyBlockSize(contentDone) {
		if (this.#breakToken?.continuesAsOverflow) {
			this.#blockOffset = 0;
			return false;
		}

		const { availableBlockSize, fragmentationType } = this.#constraintSpace;
		const consumed = this.#breakToken?.consumedBlockSize || 0;
		const limits = this.#node.blockSizeLimits();
		const explicitUsed = this.#usedBlockSize();
		const ownExtent = this.#ownExtent();
		const hasPlacedContent = this.#hasPlacedContent();

		// Compositor sizes split fragments with data-block-size so an explicit
		// height or min-height on the clone is not re-applied in full.
		this.#hasFixedBlockSize = ownExtent != null;

		if (this.#containerBreakToken && !hasPlacedContent) return false;

		// CSS2 §10.7: max-height caps an auto-height box; content past it is
		// parallel overflow (CSS Fragmentation §2.1).
		const autoMax = Math.max(limits.min, limits.max);
		if (explicitUsed == null && Number.isFinite(autoMax)) {
			const maxRemaining = Math.max(0, autoMax - consumed);
			if (this.#blockOffset >= maxRemaining) {
				this.#hasFixedBlockSize = true;
				this.#blockOffset = maxRemaining;
				if (!contentDone) this.#isAtBlockEnd = true;
				return false;
			}
		}

		if (ownExtent == null) return false;

		const remaining = Math.max(0, ownExtent - consumed);
		const fits =
			fragmentationType === FRAGMENTATION_NONE ||
			remaining <= availableBlockSize ||
			availableBlockSize <= 0;

		if (
			explicitUsed != null &&
			fits &&
			(this.#blockOffset >= remaining || !contentDone)
		) {
			this.#blockOffset = remaining;
			if (!contentDone) this.#isAtBlockEnd = true;
			return false;
		}

		if (this.#blockOffset >= remaining) {
			if (explicitUsed == null) return false;
			this.#blockOffset = availableBlockSize;
			if (!this.#containerBreakToken) {
				this.#containerBreakToken = this.#buildContainerBreakTokenForLine(0, []);
				this.#containerBreakToken.hasSeenAllChildren = true;
			}
			this.#needsBlockClip = true;
			return true;
		}

		if (!contentDone) return false;
		if (fits) {
			this.#blockOffset = remaining;
			return false;
		}

		// Under slice, the block-end inset belongs to the final fragment.
		const contentExtent = this.#blockOffset - this.#boxEnd;
		this.#blockOffset = Math.max(availableBlockSize, contentExtent);
		if (!this.#containerBreakToken) {
			this.#containerBreakToken = this.#buildContainerBreakTokenForLine(0, []);
			this.#containerBreakToken.hasSeenAllChildren = true;
		}
		this.#needsBlockClip = true;
		return true;
	}

	#buildOutput() {
		const { fragmentationType } = this.#constraintSpace;
		const consumed = this.#breakToken?.consumedBlockSize || 0;
		const contentDone = this.#inFlowContentDone();

		if (contentDone) {
			this.#blockOffset += this.#boxEnd;
		}

		const didSelfBreak = this.#applyBlockSize(contentDone);

		if (!didSelfBreak && this.#containerBreakToken && !this.#hasPlacedContent()) {
			this.#blockOffset = 0;
		}

		const fragment = new Fragment(this.#node, this.#blockOffset, this.#lineFragments);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;
		fragment.hasFixedBlockSize = this.#hasFixedBlockSize;
		fragment.needsBlockClip = this.#needsBlockClip;
		if (this.#containerBreakToken) {
			this.#containerBreakToken.consumedBlockSize = consumed + this.#blockOffset;
			this.#containerBreakToken.hasSeenAllChildren = this.#hasSeenAllChildren;
			if (!didSelfBreak && (this.#isAtBlockEnd || contentDone)) {
				this.#containerBreakToken.isAtBlockEnd = true;
				// A break between lines carries no line token; keep a break-before
				// token so continuesAsOverflow stays true and isComplete stays false.
				if (
					this.#containerBreakToken.childBreakTokens.length === 0 &&
					this.#containerBreakToken.algorithmData?.resumeItem
				) {
					this.#containerBreakToken.childBreakTokens = [
						BlockBreakToken.createBreakBefore(this.#containerBreakToken.algorithmData.resumeItem),
					];
				}
			}
			fragment.breakToken = this.#containerBreakToken;
		}
		const breakScore = fragment.breakToken
			? applyBreakInsideAvoid(this.#node, this.#breakScore, fragmentationType)
			: BreakScore.PERFECT;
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
	let hasItem = false;
	const available = constraintSpace.availableInlineSize;

	for (const child of children) {
		if (child.isAbsolutelyPositioned) {
			currentLine.push(child);
			continue;
		}
		const itemWidth = child.inlineSize ?? available / children.length;
		const cumulative = hasItem ? currentWidth + gap + itemWidth : itemWidth;
		if (hasItem && cumulative > available + 0.5) {
			lines.push(currentLine);
			currentLine = [child];
			currentWidth = itemWidth;
		} else {
			currentLine.push(child);
			currentWidth = cumulative;
		}
		hasItem = true;
	}

	if (currentLine.length > 0) lines.push(currentLine);
	return lines;
}
