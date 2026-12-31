import { containingBlockOffset } from "./absolute-children.js";
import { edgeChild, edgePage, propagatedBreakAfter, propagatedBreakBefore } from "../layout/break-propagation.js";
import {
	BlockBreakToken,
	findChildBreakToken,
	hasOnlyForcedInFlowBreaks,
	isAvoidBreakValue,
	isForcedBreakValue,
	resumedSpanner,
} from "../fragmentation/tokens.js";
import {
	ConstraintSpace,
	FRAGMENTATION_NONE,
	FRAGMENTATION_PAGE,
} from "../fragmentation/constraint-space.js";
import { Fragment, hasHandlerLayout } from "../fragmentation/fragment.js";
import { LayoutOffer, LayoutRequest } from "../layout/layout-request.js";
import { getMonolithicBlockSize, isClippedAway, isMonolithic } from "../layout/layout-helpers.js";
import {
	EarlyBreak,
	BreakScore,
	scoreClassABreak,
	isBetterBreak,
	applyBreakInsideAvoid,
} from "../fragmentation/break-scoring.js";
import { BOX_DECORATION_CLONE } from "../layout/element-layout-node.js";
import { MarginState, firstThroughCollapseChild, isSelfCollapsing } from "../layout/margin-collapsing.js";
import { hasFloat } from "../measurement/used-content.js";

/** @import { LayoutNode } from "../layout/layout-node-base.js" */
/** @import { NodeLayout } from "../handlers/registry.js" */

const FLOAT_FIT_TOLERANCE = 0.5;

/** The space for a box that is placed whole wherever it lands. */
function unfragmentedSpace(availableInlineSize) {
	return new ConstraintSpace({
		availableInlineSize,
		availableBlockSize: Infinity,
		fragmentainerBlockSize: Infinity,
		blockFragmentationType: FRAGMENTATION_NONE,
	});
}

/**
 * Core block container layout algorithm.
 *
 * Lays out block-level children sequentially. The `*layout()` generator
 * yields a LayoutRequest for each child; the driver fulfills it by
 * running the child's layout generator and returning the result via
 * generator.next(result).
 *
 * When block fragmentation is active, stops at fragmentainer boundaries
 * and produces a BlockBreakToken for continuation.
 *
 * Two-pass break scoring:
 * - Pass 1: Track best EarlyBreak at each Class A breakpoint. If the
 *   actual break is worse, the box is laid out again.
 * - Pass 2: Break at the EarlyBreak instead of waiting for space
 *   exhaustion. The box around it then weighs that break like any other.
 *
 * @returns {BlockContainerAlgorithm} Block container layout algorithm
 */
export class BlockContainerAlgorithm {
	// Inputs
	#node;
	#constraintSpace;
	#breakToken;
	#earlyBreak;

	// Cross-phase state (persist across #setup → layoutChildren → #finalize)
	#childFragments = [];
	#childBreakTokens = [];
	/** @type {Fragment["removedChildren"]} */
	#removedChildren = [];
	#blockOffset = 0;
	#margins;
	#bestEarlyBreak = null;
	#breakScore = BreakScore.PERFECT;
	#startIndex = 0;
	#hasSeenAllChildren = false;
	#isAtBlockEnd = false;
	#hasFixedBlockSize = false;
	#isPastMinimum = false;

	// The box's own block insets (padding + border) and how breaks treat them
	#containerBoxStart = 0;
	#containerBoxEnd = 0;
	#isClone = false;

	// Derived from #node/#constraintSpace during #setup, used in layoutChildren + #finalize
	#tableSpacing = 0;
	#hasRepeatingHeader = false;
	#trailing = null;
	#childGap = 0;
	#containerOffsetInFragmentainer = 0;
	/** Block size of a line that the text after an out-of-flow box continues, which #blockOffset leaves out until then. */
	#openLine = 0;
	#cachedBlockSizeLimits = null;
	// The floats of a formatting context on this page, and the offset between
	// measured viewport coordinates and fragmentainer coordinates.
	#floatContext = null;
	#ownsFloats = false;
	// The context's floats when this box shares it, for laying the box out again.
	#floatsBefore = null;

	/**
	 * @param {LayoutNode} node - Block container to lay out
	 * @param {ConstraintSpace} constraintSpace - Available fragmentainer space
	 * @param {BlockBreakToken|null} breakToken - Previous block continuation
	 * @param {EarlyBreak|null} [earlyBreak] - Child of the box to break before
	 */
	constructor(node, constraintSpace, breakToken, earlyBreak = null) {
		this.#node = node;
		this.#constraintSpace = constraintSpace;
		this.#breakToken = breakToken;
		this.#earlyBreak = earlyBreak;
		this.#containerBoxStart = (node.paddingBlockStart || 0) + (node.borderBlockStart || 0);
		this.#containerBoxEnd = (node.paddingBlockEnd || 0) + (node.borderBlockEnd || 0);
		// Every fragment of a table with collapsed borders has those of its own edge rows.
		this.#isClone =
			node.boxDecorationBreak === BOX_DECORATION_CLONE || (node.isTable && node.hasCollapsedBorders);
	}

	get node() {
		return this.#node;
	}

	/** Whether a child, or a box inside one, was moved by a handler. */
	get #holdsDeferred() {
		return this.#childBreakTokens.some((token) => token.isDeferred);
	}

	*layout() {
		const breakToken = this.#breakToken;
		// The box's own extent is complete (CSS Fragmentation §2.1, parallel
		// flows): it occupies nothing in this fragmentainer. Only descendants
		// that still continue are laid out here, as overflow.
		if (breakToken?.isComplete) return this.#buildEmptyFragment();
		// Monolithic boxes contain no break points (§4.1): placed whole, or
		// sliced as a last resort (§4.4). Their children are never laid out.
		if (isMonolithic(this.#node)) return this.#layoutMonolithic();
		if (this.#node.children.length === 0) return this.#layoutLeaf();
		// In-flow content complete, block-size not yet exhausted (§5.3): only
		// the rest of the box's extent continues here.
		if (breakToken?.hasSeenAllChildren && breakToken.childBreakTokens.length === 0) {
			return this.#layoutRemainingExtent();
		}
		this.#setup();
		if (breakToken?.continuesAsOverflow) this.#setupPastBlockEnd();
		yield* this.runBeforeChildren();
		const stoppedAt = yield* this.layoutChildren();
		if (stoppedAt) return yield* this.#layoutToEarlyBreak(stoppedAt);
		this.#blockOffset += this.#openLine;
		if (this.#holdsWholeDividedText()) {
			this.#blockOffset = Math.max(this.#blockOffset, this.#node.blockSize - this.#containerBoxEnd);
		}
		if (this.#trailing && this.#hasPlacedContent()) yield* this.#layoutTrailing();
		return this.#finalize();
	}

	/**
	 * Lay the box out again, up to the best break found in it.
	 *
	 * @param {LayoutNode} stoppedAt - The last child that was laid out
	 */
	#layoutToEarlyBreak(stoppedAt) {
		const { children, context } = this.#node;
		const laidOut = children.slice(this.#startIndex, children.indexOf(stoppedAt) + 1);
		for (const child of laidOut) context.handlers.discardLayout(child);
		if (!this.#ownsFloats) Object.assign(this.#floatContext, this.#floatsBefore);
		return new BlockContainerAlgorithm(
			this.#node,
			this.#constraintSpace,
			this.#breakToken,
			this.#bestEarlyBreak,
		).layout();
	}

	#hasConsumedExtent() {
		return (this.#breakToken?.consumedBlockSize || 0) > 0;
	}

	/**
	 * The block-start inset a continuation repeats under box-decoration-break:
	 * clone (CSS Fragmentation §5.4). The first fragment's block-start inset
	 * is the box's own.
	 */
	#clonedStartInset() {
		return this.#isClone && this.#hasConsumedExtent() ? this.#containerBoxStart : 0;
	}

	/**
	 * The insets a fragment that is not the box's last repeats under
	 * box-decoration-break: clone (§5.4): its block-end inset, plus the
	 * block-start inset of a continuation. They wrap the fragment outside
	 * the box's block-size, so they are excluded from the extent counted
	 * against it in consumedBlockSize (§5.3).
	 */
	#clonedInsets() {
		return this.#isClone ? this.#containerBoxEnd + this.#clonedStartInset() : 0;
	}

	#buildEmptyFragment() {
		const fragment = new Fragment(this.#node, 0);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;
		return { fragment, breakToken: null };
	}

	/**
	 * The box's block-size and the limits on it (border-box), which the
	 * extent of its fragments counts against (CSS Fragmentation §5.3).
	 * Table cells are sized by their row.
	 */
	#blockSizeLimits() {
		if (this.#cachedBlockSizeLimits) return this.#cachedBlockSizeLimits;
		const { specified, min, max } = this.#computeBlockSizeLimits();
		const margin = this.#constraintSpace.collapsedMarginStart;
		this.#cachedBlockSizeLimits = {
			specified: specified == null ? null : specified + margin,
			min: min + margin,
			max: max + margin,
			hasMin: min > 0,
		};
		return this.#cachedBlockSizeLimits;
	}

	#computeBlockSizeLimits() {
		const node = this.#node;
		if (node.isTableCell || typeof node.blockSizeLimits !== "function") {
			return { specified: null, min: 0, max: Infinity };
		}
		const limits = node.blockSizeLimits();
		// The columns of a flex container are stacked here, so its height does
		// not cap them either.
		const stacksColumns = node.hasFlexColumns && this.#constraintSpace.blockFragmentationType !== FRAGMENTATION_NONE;
		if (node.isTable || node.isTableSection || stacksColumns) {
			// CSS2 §17.5.3: the height of a table or a row group is a minimum,
			// never a cap on its rows. min/max-height behavior on them is
			// undefined, so do not turn a maximum into fixed-size parallel
			// overflow here.
			return {
				specified: null,
				min: Math.max(limits.min, limits.specified ?? 0),
				max: Infinity,
			};
		}
		return limits;
	}

	/**
	 * The box's used block-size, border-box: the specified block-size
	 * clamped by its limits, the minimum winning over the maximum (CSS2
	 * §10.7). Null when the block-size is auto, i.e. determined by content.
	 */
	#usedBlockSize() {
		const { specified, min, max } = this.#blockSizeLimits();
		if (specified == null) return null;
		return Math.max(min, Math.min(specified, max));
	}

	/**
	 * The extent the box reaches on its own once its in-flow content is
	 * complete, border-box: its used block-size or, when that is auto, its
	 * minimum block-size. Both are limits the extra block size of a
	 * fragmented box contributes progress towards (CSS Fragmentation §5.3).
	 * Null when only the content sizes the box.
	 */
	#ownExtent() {
		const used = this.#usedBlockSize();
		if (used != null) return used;
		const { min, hasMin } = this.#blockSizeLimits();
		return hasMin ? min : null;
	}

	/**
	 * Remaining portion of a block-size limit in this fragment's #blockOffset
	 * coordinates, floored at the box's block-start edge (collapsedMarginStart).
	 */
	#remainingExtent(extent) {
		const consumed = this.#breakToken?.consumedBlockSize || 0;
		return Math.max(
			this.#constraintSpace.collapsedMarginStart,
			extent - consumed + this.#clonedStartInset(),
		);
	}

	/**
	 * Token for a break inside this box after its in-flow content, or at the
	 * fragmentainer edge: the box's own block-size is what continues. An edge
	 * break can leave children unvisited, so the caller states what was seen.
	 */
	#selfBreakToken(consumedBlockSize, hasSeenAllChildren = true) {
		const token = new BlockBreakToken(this.#node);
		token.consumedBlockSize = Math.max(
			0,
			consumedBlockSize - this.#constraintSpace.collapsedMarginStart,
		);
		token.sequenceNumber = (this.#breakToken?.sequenceNumber ?? -1) + 1;
		token.hasSeenAllChildren = hasSeenAllChildren;
		return token;
	}

	/**
	 * Whether any child put something in this fragment. A child at its own
	 * block-end counts: its extent is placed, on this fragmentainer or an
	 * earlier one.
	 */
	#hasPlacedContent(fragments = this.#childFragments) {
		return fragments.some(
			(f) => !f.isAbsolute && (f.blockSize > 0 || f.breakToken?.isAtBlockEnd),
		);
	}

	/**
	 * Past the box's block-end (CSS Fragmentation §2.1): the box has no
	 * decorations and no extent of its own in this fragmentainer. The
	 * descendants that continue are overflow, laid out from its block-start.
	 */
	#setupPastBlockEnd() {
		this.#isAtBlockEnd = true;
		this.#containerBoxStart = 0;
		this.#containerBoxEnd = 0;
		this.#blockOffset = 0;
	}

	/**
	 * Whether the box's in-flow content is complete. Descendants continuing
	 * in parallel flows (§2.1) are overflow: they keep the box's break token
	 * alive without keeping the box itself open.
	 */
	#inFlowContentDone() {
		return this.#hasSeenAllChildren && !this.#childBreakTokens.some((t) => t.continuesInFlow);
	}

	/**
	 * Every in-flow child has been visited once the loop runs out of
	 * children: a break before or inside the last child leaves none unseen,
	 * and an input token that had seen them all still has (the children
	 * after a resumed one completed in an earlier fragmentainer).
	 */
	#computeHasSeenAllChildren() {
		const children = this.#node.children;
		const last = this.#childBreakTokens[this.#childBreakTokens.length - 1];
		if (!last || !last.continuesInFlow) return true;
		const index = children.indexOf(last.node);
		const unseenFrom = last.isBreakBefore ? index : index + 1;
		return unseenFrom >= children.length || !!this.#breakToken?.hasSeenAllChildren;
	}

	/**
	 * Place `remaining` of this box's own extent, with no further content to
	 * lay out. When it exceeds the remaining fragmentainer extent the box
	 * breaks at the fragmentainer edge and the rest continues (§5.3); each
	 * such fragment shows only its slice of the box. `cloned` is the part of
	 * `remaining` made of insets repeated by box-decoration-break: clone
	 * (§5.4), which a break leaves out of the box's consumed block-size.
	 */
	#layoutExtent(remaining, consumed, slice, cloned = 0) {
		const constraintSpace = this.#constraintSpace;
		const available = this.#constraintSpace.availableBlockSize;
		const fits = !slice || remaining <= available || available <= cloned;

		const fragment = new Fragment(this.#node, fits ? remaining : available);
		fragment.inlineSize = constraintSpace.availableInlineSize;
		fragment.needsBlockClip = !fits || consumed > 0;
		if (fits) return { fragment, breakToken: null };

		fragment.breakToken = this.#selfBreakToken(consumed + available - cloned);
		return { fragment, breakToken: fragment.breakToken };
	}

	#layoutMonolithic() {
		const node = this.#node;
		const consumed = this.#breakToken?.consumedBlockSize || 0;
		const intrinsic = (node.isTableCell ? node.intrinsicBlockSize : node.blockSize) || 0;
		// Monolithic content is normally placed whole or pushed by the parent;
		// slicing its rendering is the page-mode last resort of §4.4.
		return {
			...this.#layoutExtent(
				intrinsic - consumed,
				consumed,
				this.#constraintSpace.blockFragmentationType === FRAGMENTATION_PAGE,
			),
			breakScore: BreakScore.LAST_RESORT,
		};
	}

	#layoutLeaf() {
		const node = this.#node;
		const consumed = this.#breakToken?.consumedBlockSize || 0;
		const extent = this.#usedBlockSize() ?? node.blockSize ?? 0;
		return this.#layoutExtent(
			extent - consumed,
			consumed,
			this.#constraintSpace.blockFragmentationType !== FRAGMENTATION_NONE,
		);
	}

	#layoutRemainingExtent() {
		const node = this.#node;
		const consumed = this.#breakToken.consumedBlockSize;
		const extent = this.#ownExtent() ?? (node.isTableCell ? node.intrinsicBlockSize : node.blockSize) ?? 0;
		const remaining = extent - consumed;
		if (remaining <= 0) return this.#buildEmptyFragment();
		// A clone continuation wraps the rest of the box in its own
		// block-start inset (§5.4).
		return this.#layoutExtent(
			remaining + this.#clonedStartInset(),
			consumed,
			this.#constraintSpace.blockFragmentationType !== FRAGMENTATION_NONE,
			this.#clonedInsets(),
		);
	}

	#finalize() {
		const node = this.#node;
		const constraintSpace = this.#constraintSpace;
		const breakToken = this.#breakToken;

		this.#hasSeenAllChildren = this.#computeHasSeenAllChildren();
		const contentDone = this.#inFlowContentDone();
		// Only a break in the box's own flow truncates margins at the break;
		// a parallel flow continuing past the box (§2.1) leaves them alone.
		const hasInFlowBreak = !contentDone;

		// Class A (forced) breaks preserve margins on both sides per CSS Frag L3 §5.2;
		// Class C (unforced) breaks truncate. Thread isForcedBreak into both margin calls.
		const pendingIsForcedBreak =
			!!this.#childBreakTokens[this.#childBreakTokens.length - 1]?.isForcedBreak;

		this.#blockOffset += this.#margins.trailingMargin(
			hasInFlowBreak,
			this.#childFragments.length > 0,
			pendingIsForcedBreak,
		);

		// Mark the last child fragment when its margin-block-end was truncated
		// at a break boundary (CSS Fragmentation L3 §5.2). Forced breaks preserve
		// margins on both sides, so truncation only applies to unforced breaks.
		if (this.#margins.shouldTruncateLastChildMarginEnd(hasInFlowBreak, pendingIsForcedBreak)) {
			const lastChildFrag = this.#childFragments.findLast((child) => !child.isAbsolute);
			if (lastChildFrag && !lastChildFrag.breakToken) {
				lastChildFrag.truncateMarginBlockEnd = true;
			}
		}

		// Bottom-edge border-spacing: gap after the last row/section in the table.
		// Only on the final fragment (no break token pending).
		if (this.#tableSpacing > 0 && node.isTable && contentDone) {
			this.#blockOffset += this.#tableSpacing;
		}

		// CSS2 §10.6.7: the root of a formatting context contains its floats.
		if (this.#ownsFloats && this.#floatContext.ends.length > 0) {
			let maxEnd = -Infinity;
			for (const end of this.#floatContext.ends) {
				if (end > maxEnd) maxEnd = end;
			}
			this.#blockOffset = Math.max(this.#blockOffset, maxEnd - this.#containerOffsetInFragmentainer);
		}

		if (this.#includesBoxEnd(contentDone)) {
			this.#blockOffset += this.#containerBoxEnd;
		}

		const selfBreak = this.#applyBlockSize();

		// Empty container: no child produced visible content, all remaining
		// children were pushed. Zero out blockOffset so this fragment doesn't
		// consume space (avoids rendering an empty padding/border shell).
		// Covers both the case where no children were placed at all and the
		// case where children were placed but all have zero blockSize (e.g.
		// an <li> whose inline content had no room for even one line of text).
		if (this.#childBreakTokens.some((token) => !token.isAbsolute) && !this.#hasPlacedContent()) {
			this.#blockOffset = this.#mustPlaceInset() ? this.#containerBoxStart : 0;
			const isForced = this.#childBreakTokens.some((token) => hasOnlyForcedInFlowBreaks(token));
			if (this.#blockOffset === 0 && !isForced) this.#pushAbsoluteChildren();
		}

		const fragment = new Fragment(node, this.#blockOffset, this.#childFragments);
		fragment.inlineSize = constraintSpace.availableInlineSize;
		fragment.hasFixedBlockSize = this.#hasFixedBlockSize || this.#ownExtent() !== null;
		fragment.isPastMinimum = this.#isPastMinimum;
		fragment.collapsedMarginStart = constraintSpace.collapsedMarginStart;
		fragment.removedChildren = this.#removedChildren;
		fragment.bodyMarginOffset = this.#margins.bodyMarginOffset;

		if (selfBreak) {
			// Overflow still continuing in parallel (§2.1) resumes alongside
			// the rest of the box's extent.
			selfBreak.childBreakTokens = this.#childBreakTokens;
			fragment.breakToken = selfBreak;
			fragment.needsBlockClip = true;
		}

		// Build break token if the container needs to continue. With its own
		// extent complete, the box continues only for descendants in parallel
		// flows (§2.1): the token is at the block-end, and consumedBlockSize
		// stays at the box's whole extent.
		const needsBreakToken =
			!selfBreak && (this.#childBreakTokens.length > 0 || !this.#hasSeenAllChildren);
		if (needsBreakToken) {
			const containerToken = new BlockBreakToken(node);
			// An emptied fragment carries no insets to leave out.
			const outside = this.#hasPlacedContent()
				? this.#clonedInsets() + constraintSpace.collapsedMarginStart
				: 0;
			containerToken.consumedBlockSize =
				(breakToken?.consumedBlockSize || 0) + Math.max(0, this.#blockOffset - outside);
			containerToken.sequenceNumber = (breakToken?.sequenceNumber ?? -1) + 1;
			containerToken.childBreakTokens = this.#childBreakTokens;
			containerToken.hasSeenAllChildren = this.#hasSeenAllChildren;
			const isWaiting = contentDone && !this.#isAtBlockEnd && this.#holdsDeferred;
			// CSS2 §10.6.7: the root of a formatting context contains its floats.
			containerToken.isDeferred = isWaiting && !(this.#ownsFloats && hasFloat(containerToken));
			containerToken.isAtBlockEnd = this.#isAtBlockEnd || (contentDone && !isWaiting);
			if (!isClippedAway(containerToken)) fragment.breakToken = containerToken;
		}

		if (breakToken || fragment.breakToken) this.#recordTableGrid(fragment);

		// Report the quality of the break this container produced so an ancestor
		// can push the whole container to the next fragmentainer when it scored
		// worse than an earlier breakpoint of its own (orphans/widows two-pass).
		const breakScore = this.#strandsCaption()
			? Math.max(this.#breakScore, BreakScore.VIOLATING_BREAK_AVOID)
			: this.#breakScore;
		return {
			fragment,
			breakToken: fragment.breakToken || null,
			breakScore: fragment.breakToken ? breakScore : BreakScore.PERFECT,
		};
	}

	/** Move the absolutely positioned children on with the content they are beside. */
	#pushAbsoluteChildren() {
		const pushed = this.#childFragments.filter((child) => child.isAbsolute);
		if (pushed.length === 0) return;
		this.#childFragments = this.#childFragments.filter((child) => !child.isAbsolute);
		const waiting = this.#childBreakTokens.filter(
			(token) => !pushed.some(({ node }) => node === token.node),
		);
		const tokens = pushed.map(({ node }) => {
			this.#node.context.handlers.discardLayout(node);
			return findChildBreakToken(this.#breakToken, node) ?? BlockBreakToken.createBreakBefore(node);
		});
		const { children } = this.#node;
		this.#childBreakTokens = [...tokens, ...waiting].sort(
			(a, b) => children.indexOf(a.node) - children.indexOf(b.node),
		);
	}

	/**
	 * Record what the rows in this fragment cannot supply: column widths come
	 * from every row of the table (CSS2 §17.5.2), and a cell spanning in from
	 * an earlier fragmentainer still takes up its columns.
	 */
	#recordTableGrid(fragment) {
		const node = this.#node;
		if (!node.isTable && !node.isTableSection) return;
		if (node.isTable) fragment.tableData = node.tableData;
		const firstRow = this.#childFragments.find((child) => child.node.isTableRow);
		if (this.#breakToken && firstRow) {
			firstRow.spanningCells = node.spanningCells(firstRow.node);
		}
	}

	/**
	 * Resolve the fragment's block-size against the box's own extent.
	 *
	 * Content-sized: the fragment is as tall as its content, floored to the
	 * browser measurement when nothing in the fragment tree contributed
	 * (generated content, list markers), unless a handler changed that content.
	 *
	 * Specified block-size, or a minimum block-size on an auto box: the
	 * extent of every fragment counts against it (CSS Fragmentation §5.3).
	 * Once the in-flow content is complete, the box extends to the rest of
	 * that extent; if it exceeds the remaining fragmentainer extent, the box
	 * breaks after its content — a Class C break point (§4.1) — fills the
	 * fragmentainer, and the remainder continues. Under box-decoration-break:
	 * slice the block-end decorations move to the remainder; under clone
	 * every fragment is wrapped in its own (§5.4), outside the box's
	 * block-size. Content reaching the box's block-end completes the box's
	 * extent: what lies beyond is overflow, parallel to the content after
	 * the box (§2.1). It does not size the box, and when it breaks the box
	 * is at its block-end, continuing only for that parallel flow.
	 *
	 * @returns {BlockBreakToken|null} the token for a break inside this box
	 */
	#applyBlockSize() {
		const node = this.#node;
		if (this.#breakToken?.continuesAsOverflow) {
			this.#blockOffset = 0;
			return null;
		}
		const contentDone = this.#inFlowContentDone();
		const consumed = this.#breakToken?.consumedBlockSize || 0;
		const limits = this.#blockSizeLimits();
		const explicitUsed = this.#usedBlockSize();
		const used = this.#ownExtent();
		// A minimum block-size is a floor the content may exceed (CSS2 §10.7);
		// only a specified block-size makes content beyond it overflow (§2.1).
		this.#hasFixedBlockSize = explicitUsed != null;

		// For height:auto, max-height caps the content-derived tentative used
		// height (CSS2 §10.7). Once progress reaches that cap, later content
		// is overflow in a parallel flow just as for an explicitly sized box.
		const autoMax = Math.max(limits.min, limits.max);
		if (explicitUsed == null && Number.isFinite(autoMax)) {
			const maxRemaining = this.#remainingExtent(autoMax);
			// A broken box fills the fragmentainer (§5.3), up to its maximum.
			const isFilled =
				!contentDone && this.#hasPlacedContent() && maxRemaining <= this.#constraintSpace.availableBlockSize;
			if (this.#blockOffset >= maxRemaining || isFilled) {
				this.#hasFixedBlockSize = true;
				this.#blockOffset = maxRemaining;
				this.#isAtBlockEnd = !contentDone;
				return null;
			}
		}

		if (used == null) {
			const boxStart = this.#isClone || !this.#hasConsumedExtent() ? this.#containerBoxStart : 0;
			const boxEnd = this.#includesBoxEnd(contentDone) ? this.#containerBoxEnd : 0;
			const contentHeight = this.#blockOffset - boxStart - boxEnd;
			// The measurement covers the whole box, so only an unbroken one can
			// be floored to it.
			if (
				contentHeight === 0 &&
				this.#childFragments.length > 0 &&
				this.#childBreakTokens.length === 0 &&
				node.element &&
				!this.#breakToken &&
				!hasHandlerLayout({
					removedChildren: this.#removedChildren,
					childFragments: this.#childFragments,
				})
			) {
				const measured = node.isTableCell ? node.intrinsicBlockSize : node.blockSize;
				if (measured > this.#blockOffset) this.#blockOffset = measured;
			}
			return null;
		}

		// A clone continuation wraps the rest of the box in its own
		// block-start inset (§5.4).
		const remaining = this.#remainingExtent(used);
		// The rest of the extent goes with the child a handler moved.
		if (this.#holdsDeferred && this.#blockOffset < remaining) {
			// The clone would show a minimum in full, over the content after it.
			this.#hasFixedBlockSize = true;
			return null;
		}
		const available = this.#constraintSpace.availableBlockSize;
		const fits =
			this.#constraintSpace.blockFragmentationType === FRAGMENTATION_NONE ||
			remaining <= available ||
			available <= 0;

		// A box whose own extent fits the space left reaches its block-end as
		// soon as its content stops: either the content filled the extent, or
		// it broke, and what is left of it is overflow (§2.1). An empty
		// fragment is not a break inside the box — #finalize zeroes it, and
		// the box is pushed whole instead.
		if (
			this.#hasFixedBlockSize &&
			fits &&
			this.#hasPlacedContent() &&
			(this.#blockOffset >= remaining || !contentDone)
		) {
			this.#blockOffset = remaining;
			this.#isAtBlockEnd = !contentDone;
			return null;
		}

		if (this.#blockOffset >= remaining) {
			if (!this.#hasFixedBlockSize) {
				this.#isPastMinimum = contentDone && this.#blockOffset > remaining;
				return null;
			}
			// A top-of-fragmentainer child can make progress beyond both the
			// fragmentainer and this box's remaining extent. Break the box at
			// the fragmentainer edge and carry the child token forward; never
			// record the overflowing child size as progress in the box itself.
			this.#blockOffset = available;
			this.#breakScore = applyBreakInsideAvoid(
				node,
				BreakScore.PERFECT,
				this.#constraintSpace.blockFragmentationType,
			);
			return this.#selfBreakToken(
				consumed + this.#blockOffset - this.#clonedInsets(),
				this.#hasSeenAllChildren,
			);
		}
		if (!contentDone) return null;
		if (fits) {
			this.#blockOffset = remaining;
			return null;
		}

		// The block-end inset stays with this fragment under clone; under
		// slice it belongs to the last fragment.
		const contentExtent = this.#isClone
			? this.#blockOffset
			: this.#blockOffset - this.#containerBoxEnd;
		this.#blockOffset = Math.max(available, contentExtent);
		this.#breakScore = applyBreakInsideAvoid(
			node,
			BreakScore.PERFECT,
			this.#constraintSpace.blockFragmentationType,
		);
		return this.#selfBreakToken(consumed + this.#blockOffset - this.#clonedInsets());
	}

	#enterFloatContext() {
		const { floatContext, isNewFormattingContext } = this.#constraintSpace;
		const isRoot = !floatContext || isNewFormattingContext || this.#node.establishesBlockFormattingContext;
		this.#ownsFloats = isRoot;
		this.#floatContext = isRoot ? { delta: floatContext?.delta ?? null, ends: [], pushedSides: new Set() } : floatContext;
		if (!isRoot) {
			const { delta, ends, pushedSides } = floatContext;
			this.#floatsBefore = { delta, ends: [...ends], pushedSides: new Set(pushedSides) };
		}
	}

	#measuredLineStart(child, index = 0) {
		const { blockStarts, inkBlockSizes, count } = child.measureLines();
		if (!count) return null;
		const live = child.lineBlockStarts();
		let minGap = Infinity;
		for (let i = 1; i < blockStarts.length; i++) {
			const gap = blockStarts[i] - blockStarts[i - 1];
			if (gap < minGap) minGap = gap;
		}
		const lineHeight = Math.max(child.lineHeight || 0, minGap < Infinity ? minGap : 0);
		return live[index] + (inkBlockSizes[index] - lineHeight) / 2;
	}

	/** What separates a measured position from its place on the page, taken from what comes before the float. */
	#pageOffset(float) {
		const context = this.#floatContext;
		if (context.ends.length > 0) return context.delta;
		const { element, context: { axes } } = this.#node;
		const { floatContext, isNewFormattingContext, collapsedThrough } = this.#constraintSpace;
		// Margins collapse through an empty box, so its position says nothing.
		const previous = this.#childFragments.findLast(({ node, blockSize }) => !node.isOutOfFlow && blockSize > 0);
		const end = this.#containerOffsetInFragmentainer + this.#blockOffset + this.#openLine;
		if (previous?.node.isInlineNode && previous.childFragments.length > 0) {
			const lastLine = this.#measuredLineStart(previous.node, previous.node.measureLines().count - 1);
			context.delta = lastLine - end + previous.childFragments.at(-1).blockSize;
		} else if (previous?.node.element) {
			context.delta = axes.blockEnd(previous.node.element.getBoundingClientRect()) - end;
		} else if ((floatContext || isNewFormattingContext) && element && !this.#breakToken) {
			context.delta = axes.blockStart(element.getBoundingClientRect()) - this.#containerOffsetInFragmentainer - collapsedThrough;
		} else {
			// A table is measured with the rows and content of earlier pages, so
			// only the float itself tells where a continuation starts.
			context.delta ??= floatContext || this.#breakToken
				? axes.blockStart(float.element.getBoundingClientRect()) - (float.marginBlockStart || 0) - end
				: measuredPageStart(float.element, axes) - (this.#constraintSpace.fragmentainerContentStart || 0);
		}
		return context.delta;
	}

	/** Lay out a float where the browser put it. It takes no room in the flow. */
	*#layoutFloat(child, token) {
		const { axes, handlers, pushedFloats, removedFloats } = this.#node.context;
		const context = this.#floatContext;
		const push = () => {
			const outgoing = token ?? BlockBreakToken.createBreakBefore(child);
			outgoing.isDeferred = true;
			this.#childBreakTokens.push(outgoing);
			const side = child.styleMap.get("float")?.value;
			if (side) context.pushedSides.add(side);
		};
		if (pushedFloats.has(child)) return push();
		const resumed = token && !token.isBreakBefore ? token : null;
		const rect = child.element.getBoundingClientRect();
		const marginStart = resumed ? 0 : child.marginBlockStart || 0;
		const measured = axes.blockStart(rect) - marginStart;
		const contentStart = this.#constraintSpace.fragmentainerContentStart || 0;
		const start = resumed ? this.#containerOffsetInFragmentainer : measured - this.#pageOffset(child);
		if (resumed && context.delta === null) {
			const visibleStart = axes.blockStart(rect) +
				(resumed.childBreakTokens.length === 0 ? resumed.consumedBlockSize : 0);
			context.delta = visibleStart - start;
		}
		const pageSize = this.#constraintSpace.fragmentainerBlockSize;
		const room = pageSize - start - marginStart;
		const isWhole = isMonolithic(child) ||
			isAvoidBreakValue(child.breakInside, this.#constraintSpace.blockFragmentationType);
		const isFirst = start <= contentStart + FLOAT_FIT_TOLERANCE;
		// CSS2 §9.5.1: a float is no higher than the ones before it.
		const isBehind = context.pushedSides.size > 0;
		const isMoved = !resumed &&
			(isBehind || (!isFirst && (room <= FLOAT_FIT_TOLERANCE || (isWhole && axes.blockSize(rect) > room + FLOAT_FIT_TOLERANCE))));
		const space = new ConstraintSpace({
			availableInlineSize: this.#constraintSpace.availableInlineSize,
			availableBlockSize: Math.max(0, room),
			fragmentainerBlockSize: pageSize,
			blockOffsetInFragmentainer: start + marginStart,
			containingBlockOffset: this.#containingBlockOffset(),
			blockFragmentationType: this.#constraintSpace.blockFragmentationType,
			fragmentainerContentStart: isFirst ? start + marginStart : this.#constraintSpace.fragmentainerContentStart,
			isAtFragmentainerStart: isFirst,
		});
		const offered = yield new LayoutOffer(child, space, token, () => isMoved);
		if (offered && !offered.fragment && !offered.isPushed) {
			removedFloats.add(child);
			this.#leaveOut(child, space, offered.breakToken);
			return;
		}
		if (isMoved) {
			if (offered?.fragment) handlers.discardLayout(child);
			// The text after it was measured beside it.
			if (room > FLOAT_FIT_TOLERANCE) pushedFloats.add(child);
			return push();
		}
		const result = offered?.fragment ? offered : yield new LayoutRequest(child, space, resumed);
		const isPoorBreak = result.fragment.blockSize === 0 || result.breakScore >= BreakScore.VIOLATING_BREAK_AVOID;
		if (!resumed && !isFirst && result.breakToken && isPoorBreak) {
			handlers.discardLayout(child);
			pushedFloats.add(child);
			return push();
		}
		result.fragment.blockOffset = start + marginStart - this.#containerOffsetInFragmentainer;
		result.fragment.isFloat = true;
		this.#childFragments.push(result.fragment);
		context.ends.push(start + marginStart + result.fragment.blockSize + (result.breakToken ? 0 : child.marginBlockEnd || 0));
		if (result.breakToken) {
			result.breakToken.isDeferred = true;
			this.#childBreakTokens.push(result.breakToken);
		}
	}

	/** CSS2 §9.5.2: a box that clears a float moved to the next page follows it there. */
	#clearsPushedFloat(child) {
		const { pushedSides } = this.#floatContext;
		if (pushedSides.size === 0 || !this.#margins.collapses || child.isInlineNode) return false;
		const clear = child.styleMap.get("clear")?.value ?? "none";
		return clear === "both" || pushedSides.has(clear);
	}

	/** Floats move text, and boxes that clear them or cannot overlap them. */
	#placeBesideFloats(child) {
		const context = this.#floatContext;
		if (context.ends.length === 0 || !this.#margins.collapses) return;
		const { axes } = this.#node.context;
		if (child.isInlineNode) {
			const measured = this.#measuredLineStart(child);
			if (measured !== null) {
				const start = measured - context.delta - this.#containerOffsetInFragmentainer;
				// Text can be measured above the place where its box resumes.
				this.#blockOffset = this.#breakToken ? Math.max(this.#blockOffset, start) : start;
			}
			return;
		}
		const isMoved = child.establishesBlockFormattingContext || (child.styleMap.get("clear")?.value ?? "none") !== "none";
		if (!isMoved) return;
		const measured = axes.blockStart(child.element.getBoundingClientRect());
		this.#blockOffset = Math.max(this.#blockOffset, measured - context.delta - this.#containerOffsetInFragmentainer);
	}

	/** Lines that text shares with the text before it: an out-of-flow box between them does not end its line. */
	#sharedLines(previous, child) {
		const lastStart = this.#measuredLineStart(previous, previous.measureLines().count - 1);
		const start = this.#measuredLineStart(child);
		if (start === null || lastStart === null) return 0;
		return Math.abs(start - lastStart) < (child.lineHeight || 0) / 2 ? 1 : 0;
	}

	/**
	 * Whether the box only holds text that out-of-flow boxes divide, all of it
	 * here. Runs measured apart miss the height of a line that has something
	 * tall in one of them, but the browser's box includes it.
	 */
	#holdsWholeDividedText() {
		if (this.#childFragments.length < 2 || this.#breakToken || this.#childBreakTokens.length > 0) return false;
		const inFlow = this.#childFragments.filter(({ node }) => !node.isOutOfFlow);
		if (inFlow.length < 2 || !inFlow.every(({ node }) => node.isInlineNode)) return false;
		return !this.#node.isTableCell && this.#usedBlockSize() === null;
	}

	/** The text after a run of text in the same paragraph, which out-of-flow boxes divide. */
	*#textAfter(index) {
		const { children } = this.#node;
		if (!this.#margins.collapses) return;
		for (let i = index + 1; i < children.length; i++) {
			if (children[i].isOutOfFlow) continue;
			if (!children[i].isInlineNode) return;
			yield children[i];
		}
	}

	/** Lines after a run of text in the same paragraph, counted until there are enough for its widows. */
	#linesAfter(index) {
		let previous = this.#node.children[index];
		let count = 0;
		for (const next of this.#textAfter(index)) {
			count += next.measureLines().count - this.#sharedLines(previous, next);
			if (count >= (previous.widows || 2)) break;
			previous = next;
		}
		return count;
	}

	#setup() {
		const node = this.#node;
		const constraintSpace = this.#constraintSpace;
		const breakToken = this.#breakToken;

		if (breakToken) {
			// Resumption: skip children before the first child break token.
			const firstChildToken = breakToken.childBreakTokens[0];
			if (firstChildToken) {
				this.#startIndex = node.children.indexOf(firstChildToken.node);
				if (this.#startIndex === -1) this.#startIndex = 0;
			}
		}

		// Start blockOffset at the container's top padding+border.
		// For slice (default): only on the first fragment with any extent —
		// a zero-progress continuation still owes its block-start decorations.
		// For clone: on every fragment (repeated decorations).
		this.#blockOffset = this.#isClone || !this.#hasConsumedExtent() ? this.#containerBoxStart : 0;
		if (!this.#hasConsumedExtent()) this.#blockOffset += node.markerLineBlockSize || 0;

		// Table border-spacing (separated borders model): adds gaps between
		// rows/sections and at table edges. Non-zero only for <table> and
		// <thead>/<tbody>/<tfoot> nodes whose table uses border-collapse: separate.
		this.#tableSpacing = node.borderSpacingBlock;

		// Top-edge border-spacing: gap before the first row/section in the table.
		// Only on the first fragment with any extent: continuations start at the break.
		if (this.#tableSpacing > 0 && node.isTable && !this.#hasConsumedExtent()) {
			this.#blockOffset += this.#tableSpacing;
		}

		this.#margins = new MarginState(
			constraintSpace.bodyMarginBlockStart || 0,
			node.collapsesChildMargins !== false,
		);
		this.#childGap = node.childGapBlock || 0;

		this.#containerOffsetInFragmentainer = constraintSpace.blockOffsetInFragmentainer;
		this.#enterFloatContext();
	}

	#repeatedGroups() {
		const groups = [];
		if (!this.#node.isTable || this.#constraintSpace.blockFragmentationType !== FRAGMENTATION_PAGE) return groups;
		const { children } = this.#node;
		const token = this.#breakToken;
		// A bottom caption or overflow can continue after the last row.
		if (token?.isAtBlockEnd) return groups;
		const resume = token?.childBreakTokens[0]?.node;
		const lastGroup = children.findLastIndex((child) => child.display !== "table-caption");
		if (children.indexOf(resume) > lastGroup) return groups;

		// CSS Tables 3 §6.2: a repeating header or footer can occupy up to a quarter of the page.
		const limit = this.#constraintSpace.fragmentainerBlockSize / 4;
		const [header, footer] = ["header", "footer"].map((role) =>
			children.find((child) => child.repeatOnBreak === role && child.blockSize <= limit),
		);
		if (header) {
			this.#hasRepeatingHeader = true;
			if (token && !findChildBreakToken(token, header)) groups.push({ child: header, isRepeated: true });
		}
		if (!footer || children.every((child) => child === footer || child.blockSize === 0)) return groups;
		groups.push({ child: footer, isRepeated: this.#hasConsumedExtent(), isAtEnd: true });
		return groups;
	}

	*runBeforeChildren() {
		const descriptors = this.#node.context.handlers.beforeChildren({
			node: this.#node,
			constraintSpace: this.#constraintSpace,
			breakToken: this.#breakToken,
		});

		for (const descriptor of [...this.#repeatedGroups(), ...descriptors]) {
			if (descriptor.isAtEnd) {
				this.#trailing = descriptor;
			} else {
				yield* this.#layoutDescribed(descriptor);
				this.#blockOffset += this.#tableSpacing;
			}
		}
	}

	*#layoutDescribed(descriptor) {
		const cs =
			descriptor.constraintSpace ?? unfragmentedSpace(this.#constraintSpace.availableInlineSize);
		const result = yield new LayoutRequest(descriptor.child, cs, null);
		if (descriptor.isRepeated) result.fragment.isRepeated = true;
		if (descriptor.child.blockSize > result.fragment.blockSize) {
			result.fragment.blockSize = descriptor.child.blockSize;
		}
		this.#childFragments.push(result.fragment);
		this.#blockOffset += result.fragment.blockSize;
		return result.fragment;
	}

	*#layoutTrailing() {
		// A row or section that moved to the next page is below the spacing already.
		const last = this.#childFragments.at(-1);
		const isPushed = [last, last.childFragments.at(-1)].some((fragment) => fragment?.blockSize === 0 && fragment.breakToken);
		this.#blockOffset = last.blockOffset + last.blockSize + (isPushed ? 0 : this.#tableSpacing);
		const fragment = yield* this.#layoutDescribed(this.#trailing);
		fragment.blockOffset = this.#blockOffset - fragment.blockSize;
	}

	/**
	 * Whether this fragment carries the box's block-end padding and border:
	 * the last one under slice, every one under clone (§5.4).
	 */
	#includesBoxEnd(contentDone) {
		if (this.#isClone && this.#childBreakTokens.length > 0) return true;
		return contentDone && !this.#holdsDeferred;
	}

	#marginOverflowedFragmentainer() {
		return (
			this.#constraintSpace.blockFragmentationType !== FRAGMENTATION_NONE &&
			this.#blockOffset >= this.#constraintSpace.availableBlockSize &&
			this.#childFragments.some((child) => !child.isAbsolute && !child.isRepeated)
		);
	}

	#sizeLeft(child) {
		const token = findChildBreakToken(this.#breakToken, child);
		if (!child.isInlineNode) return child.blockSize - (token?.consumedBlockSize ?? 0);
		const { count, blockStarts } = child.measureLines();
		const placed = token ? this.#breakToken.consumedBlockSize - this.#containerBoxStart : 0;
		return count > 0 ? blockStarts.at(-1) - blockStarts[0] + child.lineHeight - placed : 0;
	}

	/**
	 * Whether a child leaves room for the box's block-end inset. Under slice
	 * only the last fragment has one (§5.4), so a child that breaks does not.
	 */
	#reservesEnd(child) {
		if (this.#isClone) return true;
		return child === this.#node.children.findLast((item) => !item.isOutOfFlow && item !== this.#trailing?.child) &&
			this.#blockOffset + this.#sizeLeft(child) + this.#trailingSize() <= this.#constraintSpace.availableBlockSize;
	}

	#trailingSize() {
		return this.#trailing ? this.#trailing.child.blockSize + this.#tableSpacing : 0;
	}

	/**
	 * Block space left for a child: the space the parent made available to
	 * this box, less what is placed and the block-end inset it leaves room for.
	 */
	#remainingSpace(child) {
		// Chromium truncates the spacing before a break. Rows that resume below
		// spacing drawn on this page fit there only when this edge keeps no room.
		const resumesBelowSpacing =
			this.#breakToken &&
			(!this.#hasConsumedExtent() || this.#childFragments.some((fragment) => fragment.isRepeated));
		const boxEnd = this.#reservedBoxEnd();
		const edgeSpacing = this.#node.isTable ? this.#tableSpacing : 0;
		// Sizing the child measures its lines, so only a box with an end inset or table spacing asks.
		const reservesEnd = (boxEnd > 0 || edgeSpacing > 0) && this.#reservesEnd(child);
		const keepsSpacing = (reservesEnd || this.#isAtBlockEnd) && !resumesBelowSpacing;
		return (
			this.#constraintSpace.availableBlockSize - this.#blockOffset - (reservesEnd ? boxEnd : 0) -
			(keepsSpacing ? edgeSpacing : 0) - this.#trailingSize()
		);
	}

	/**
	 * The block-end inset a child must still leave room for. Once the box's
	 * own extent is placed the inset lies within it, and what follows is
	 * overflow laid out against the fragmentainer (§2.1), reserving nothing.
	 * Insets that fill a fragmentainer leave no room on the next one either, so
	 * they reserve nothing.
	 */
	#reservedBoxEnd() {
		if (this.#isAtBlockEnd || this.#containerBoxEnd === 0) return 0;
		const { isAtFragmentainerStart, availableBlockSize } = this.#constraintSpace;
		if (isAtFragmentainerStart && this.#containerBoxStart + this.#containerBoxEnd >= availableBlockSize) return 0;
		const used = this.#usedBlockSize();
		if (used == null) return this.#containerBoxEnd;
		return this.#blockOffset >= this.#remainingExtent(used) ? 0 : this.#containerBoxEnd;
	}

	#namedPageChanged(child, prevInFlow) {
		if (
			this.#constraintSpace.blockFragmentationType !== FRAGMENTATION_PAGE ||
			!prevInFlow ||
			!(this.#hasPlacedContent() || holdsAbsoluteBox(this.#childFragments))
		) {
			return false;
		}
		const inherited = this.#node.usedPage ?? this.#node.page;
		return (edgePage(prevInFlow, true) ?? inherited) !== (edgePage(child) ?? inherited);
	}

	#buildChildConstraint(remainingSpace, collapseAdj) {
		const { blockFragmentationType } = this.#constraintSpace;
		const childOffset = this.#containerOffsetInFragmentainer + this.#blockOffset - collapseAdj;
		// Leading insets can move nested boxes down an otherwise empty fragmentainer.
		const hasContentAbove = this.#hasContentAbove();
		const contentStart = hasContentAbove
			? this.#constraintSpace.fragmentainerContentStart
			: childOffset;
		return new ConstraintSpace({
			availableInlineSize: this.#constraintSpace.availableInlineSize,
			availableBlockSize: Math.max(0, remainingSpace + collapseAdj),
			fragmentainerBlockSize: this.#constraintSpace.fragmentainerBlockSize,
			blockOffsetInFragmentainer: childOffset,
			containingBlockOffset: this.#containingBlockOffset(),
			collapsedMarginStart: collapseAdj,
			blockFragmentationType,
			fragmentainerContentStart: contentStart,
			isAtFragmentainerStart: blockFragmentationType === FRAGMENTATION_NONE || !hasContentAbove,
			isLastResort: this.#constraintSpace.isLastResort && !hasContentAbove,
			reservedBlockStart: this.#constraintSpace.reservedBlockStart,
			reservedBlockEnd: this.#constraintSpace.reservedBlockEnd,
		});
	}

	#containingBlockOffset() {
		return containingBlockOffset(this.#node, this.#constraintSpace, this.#breakToken);
	}

	/**
	 * Whether content precedes this child in the fragmentainer. With none,
	 * pushing cannot help — the next fragmentainer offers no more room — so
	 * the child is laid out here and overflows instead. The space above may
	 * be the body margin rather than content, and the box's own block-start
	 * inset is not content either: a box whose inset alone fills its
	 * block-size would otherwise push the same child forever. So would a
	 * repeated header, which is above the child in every fragmentainer.
	 */
	#hasContentAbove() {
		const contentStart = this.#constraintSpace.fragmentainerContentStart || 0;
		return (
			this.#containerOffsetInFragmentainer > contentStart ||
			this.#hasPlacedContent(this.#childFragments.filter((fragment) => !fragment.isRepeated))
		);
	}

	/**
	 * Whether the box's block-start inset stays here without any content below
	 * it, because the next fragmentainer has no more room for the two together.
	 * One where handlers reserve less space can have more. A cloned inset is
	 * repeated there, so placing it here makes no progress.
	 */
	#mustPlaceInset() {
		if (this.#hasContentAbove() || this.#isClone || this.#hasConsumedExtent()) return false;
		const { reservedBlockStart, reservedBlockEnd } = this.#constraintSpace;
		return !!this.#breakToken || reservedBlockStart + reservedBlockEnd === 0;
	}

	#fragmentainerExhausted() {
		return (
			this.#constraintSpace.blockFragmentationType !== FRAGMENTATION_NONE &&
			this.#blockOffset >= this.#constraintSpace.availableBlockSize
		);
	}

	/** Whether a break found earlier in the box is better than one of this score. */
	#hasBetterBreak(score) {
		return !this.#earlyBreak && this.#bestEarlyBreak?.score < score;
	}

	/**
	 * What a break in this box scores in the box around it. All breaks in a
	 * `break-inside: avoid` box violate that alike, which says nothing about
	 * which of them is best.
	 */
	#scoreForParent(score) {
		return applyBreakInsideAvoid(this.#node, score, this.#constraintSpace.blockFragmentationType);
	}

	#scoreBreakBetween(prevChild, nextChild) {
		const score = scoreClassABreak(prevChild, nextChild, this.#constraintSpace.blockFragmentationType);
		return this.#spanningCellScore(nextChild, score);
	}

	/**
	 * The score of a break before or inside a row, which also breaks the cells
	 * spanning into it. Those cells are inside the rows they start in, so
	 * `break-inside: avoid` on either applies (CSS Fragmentation §4.4).
	 */
	#spanningCellScore(row, score) {
		const spanningCells = row.isTableRow ? this.#node.spanningCells?.(row) : null;
		if (!spanningCells) return score;
		const fragType = this.#constraintSpace.blockFragmentationType;
		return spanningCells.reduce(
			(worst, cell) => applyBreakInsideAvoid(cell.row, applyBreakInsideAvoid(cell.node, worst, fragType), fragType),
			score,
		);
	}

	/**
	 * Token for a break before a child. One already underway can follow a
	 * deferred child, and keeps its place.
	 */
	#tokenBefore(child) {
		const token = findChildBreakToken(this.#breakToken, child);
		return token && !token.isBreakBefore ? token : BlockBreakToken.createBreakBefore(child);
	}

	/** @returns {LayoutNode|null} The next child when an earlier break is better */
	#breakBetween(prevChild, nextChild) {
		const score = this.#scoreBreakBetween(prevChild, nextChild);
		if (this.#hasBetterBreak(score)) return nextChild;
		this.#childBreakTokens.push(this.#tokenBefore(nextChild));
		this.#breakScore = this.#scoreForParent(score);
		return null;
	}

	#hasPlacedBodyRow() {
		return this.#childFragments.some((fragment) => {
			const node = fragment.node;
			if (node.isTableHeaderGroup || node === this.#trailing?.child || node.display === "table-caption") return false;
			if (node.isTableSection) {
				return fragment.childFragments.some((row) => row.node?.isTableRow && row.blockSize > 0);
			}
			return fragment.blockSize > 0;
		});
	}

	/** Whether a break here would leave a table's caption without a row of its body. */
	#strandsCaption() {
		return (
			this.#node.isTable &&
			this.#childFragments.some((fragment) => fragment.node.display === "table-caption") &&
			!this.#hasPlacedBodyRow()
		);
	}

	#updateBestEarlyBreak(prevInFlow, child) {
		// §4.1: a break point is between boxes in the flow, which floats are not.
		const hasPlacedInFlow = this.#childFragments.some(
			({ blockSize, isFloat, isAbsolute }) => blockSize > 0 && !isFloat && !isAbsolute,
		);
		if (this.#constraintSpace.blockFragmentationType === FRAGMENTATION_NONE || !prevInFlow || !hasPlacedInFlow) {
			return;
		}
		// Repeated page headers: a prefix without placed body rows leaves the
		// same header ahead of the first row, so it cannot improve that split.
		if (this.#hasRepeatingHeader && !this.#hasPlacedBodyRow()) {
			return;
		}

		const candidate = new EarlyBreak(child, this.#scoreBreakBetween(prevInFlow, child));
		if (isBetterBreak(candidate, this.#bestEarlyBreak)) {
			this.#bestEarlyBreak = candidate;
		}
	}

	#childBreakScore(result) {
		// Quality of the break this child produced, as seen from this container:
		// orphans/widows violations are reported by inline content and nested
		// block containers.
		return this.#spanningCellScore(result.fragment.node, result.breakScore ?? BreakScore.PERFECT);
	}

	/** Leave out a child that is fixed or that a handler removed, or moved when it has a token. */
	#leaveOut(child, constraintSpace, token) {
		this.#removedChildren.push({ node: child, constraintSpace });
		if (token) this.#childBreakTokens.push(BlockBreakToken.createDeferred(token));
	}

	/**
	 * The token for a break before a child, or null to place the child here.
	 *
	 * @param {LayoutNode} child
	 * @param {{ token: BlockBreakToken|null, isTaken: boolean, isFirstInFlow: boolean, marginOverflowed: boolean, blockOffsetBeforeMargin: number, prevInFlow: LayoutNode|null }} position - `prevInFlow` is null for a float, which takes no part in page-name breaks
	 * @param {boolean} isTooTall
	 * @returns {BlockBreakToken|null}
	 */
	#breakBefore(child, position, isTooTall) {
		if (this.#constraintSpace.isFullyReserved) return position.token ?? BlockBreakToken.createBreakBefore(child);
		const isUnforced = position.marginOverflowed || isTooTall || this.#earlyBreak?.node === child;
		return this.#forcedBreakBefore(child, position) ?? (isUnforced ? this.#tokenBefore(child) : null);
	}

	#forcedBreakBefore(child, { token, isTaken, isFirstInFlow, blockOffsetBeforeMargin, prevInFlow }) {
		if (isTaken || token) return null;
		// CSS Break §4.1: even a zero-height sibling creates a class A break.
		// With nothing above the first child, a break would leave an empty fragmentainer.
		// Placed floats also put content before the first in-flow child; §3.1.1
		// propagation onto a box is already handled by `isTaken` above.
		if (!isFirstInFlow || this.#hasPlacedContent() || (blockOffsetBeforeMargin > 0 && this.#hasContentAbove())) {
			const before = propagatedBreakBefore(child);
			if (isForcedBreakValue(before)) return BlockBreakToken.createBreakBefore(child, true, before);
		}
		// CSS Paged Media §8.1: a change in the used `page` value forces a page break.
		if (this.#namedPageChanged(child, prevInFlow)) {
			return BlockBreakToken.createBreakBefore(child, true);
		}
		return null;
	}

	/**
	 * Whether a child moves on whole for want of room.
	 *
	 * @param {LayoutNode} child
	 * @param {BlockBreakToken|null} breakToken - Its token, once it has started
	 * @param {number} remainingSpace
	 * @param {NodeLayout|null} [placed] - A handler's layout of the child
	 * @returns {boolean}
	 */
	#isTooTallToPlace(child, breakToken, remainingSpace, placed = null) {
		if (breakToken || !this.#hasContentAbove()) return false;
		if (placed) {
			return placed.fragment.isBlockSizeSet && !placed.breakToken && placed.fragment.blockSize > remainingSpace;
		}
		return isMonolithic(child) && getMonolithicBlockSize(child, this.#constraintSpace) > remainingSpace;
	}

	/**
	 * A break needs a following content box. Absolutely positioned boxes ahead
	 * of it have their static position after the break, so they move on with it.
	 *
	 * @param {number} index - The child before the break
	 * @returns {LayoutNode|null} The content box, or null when there is none
	 */
	#moveToBoxAfter(index) {
		const absolute = [];
		for (const child of this.#node.children.slice(index + 1)) {
			if (child.isAbsolutelyPositioned) {
				absolute.push(BlockBreakToken.createBreakBefore(child));
			} else if (child !== this.#trailing?.child && child.position !== "fixed") {
				this.#childBreakTokens.push(...absolute);
				return child;
			}
		}
		return null;
	}

	/**
	 * Lay out an absolutely positioned child. It takes no space and no part in
	 * margin collapsing (CSS2 §9.6), and one that breaks continues in a flow
	 * parallel to its siblings (CSS Fragmentation §2.1).
	 *
	 * @param {LayoutNode} child
	 * @param {BlockBreakToken|null} token
	 */
	*#layoutAbsoluteChild(child, token) {
		const { handlers } = this.#node.context;
		const { blockFragmentationType, isFullyReserved } = this.#constraintSpace;
		const started = token?.isBreakBefore ? null : token;
		const isWhole =
			blockFragmentationType === FRAGMENTATION_NONE ||
			(!started && child.children.length === 0 && child.isSizedByContainingBlock);
		const isStatic = !!started || child.hasStaticBlockPosition;
		const canPush = !started && !isWhole && isStatic && this.#hasContentAbove();
		const constraintSpace = isWhole
			? unfragmentedSpace(this.#constraintSpace.availableInlineSize)
			: this.#absoluteConstraint(child, isStatic, canPush, !!started);
		const isPushed = (space) => {
			if (isFullyReserved) return true;
			if (!canPush) return false;
			const room = space.availableBlockSize;
			return room <= 0 || (isMonolithic(child) && getMonolithicBlockSize(child, space) > room);
		};

		const offered = yield new LayoutOffer(child, constraintSpace, started, isPushed);
		if (offered && !offered.fragment && !offered.isPushed) {
			this.#leaveOut(child, constraintSpace, offered.breakToken);
			return;
		}
		if (offered?.isPushed || isPushed(constraintSpace)) {
			if (offered?.fragment) handlers.discardLayout(child);
			this.#childBreakTokens.push(started ?? BlockBreakToken.createBreakBefore(child));
			return;
		}

		const result = offered ?? (yield new LayoutRequest(child, constraintSpace, started));
		const { fragment, breakToken } = result;
		if (canPush && breakToken?.continuesOwnBox) {
			const score = applyBreakInsideAvoid(child, result.breakScore ?? BreakScore.PERFECT, blockFragmentationType);
			if (fragment.blockSize === 0 || score > BreakScore.PERFECT) {
				handlers.discardLayout(child);
				this.#childBreakTokens.push(BlockBreakToken.createBreakBefore(child));
				return;
			}
		}
		fragment.blockOffset = this.#blockOffset;
		this.#childFragments.push(fragment);
		if (breakToken) this.#childBreakTokens.push(breakToken);
	}

	/**
	 * The space for an absolutely positioned child that can break.
	 */
	#absoluteConstraint(child, isStatic, hasContentAbove, isContinuation = false) {
		const { availableInlineSize, availableBlockSize, fragmentainerBlockSize, blockFragmentationType } =
			this.#constraintSpace;
		const marginStart = isContinuation ? 0 : child.marginBlockStart || 0;
		// Bottom-anchored: stays unfragmented unless taller than the fragmentainer.
		let start = 0;
		let available = fragmentainerBlockSize;
		if (isStatic) {
			const offset = this.#blockOffset + marginStart;
			start = this.#containerOffsetInFragmentainer + offset;
			available = Math.max(0, availableBlockSize - offset);
		} else if (!child.hasAutoBlockStartInset) {
			start = this.#containingBlockOffset() + (child.insetBlockStart ?? 0) + marginStart;
			available = Math.max(0, fragmentainerBlockSize - start);
		}
		return new ConstraintSpace({
			availableInlineSize,
			availableBlockSize: available,
			fragmentainerBlockSize,
			blockOffsetInFragmentainer: start,
			containingBlockOffset: start + (isContinuation ? 0 : child.borderBlockStart || 0),
			blockFragmentationType,
			fragmentainerContentStart: hasContentAbove ? 0 : start,
			isAtFragmentainerStart: !hasContentAbove,
		});
	}

	/** @returns {Generator<LayoutRequest, LayoutNode|null>} The child reached when an earlier break is better */
	*layoutChildren() {
		const node = this.#node;
		const breakToken = this.#breakToken;
		const children = node.children;
		const { handlers } = node.context;

		// Children without a token before the last resumed child completed in
		// an earlier fragmentainer: resumed tokens are sparse, and parallel
		// flows (§2.1) can leave completed children between them.
		const lastResumed = breakToken?.childBreakTokens[breakToken.childBreakTokens.length - 1];
		const resumedThrough = lastResumed ? children.indexOf(lastResumed.node) : -1;
		let placedInFlow = false;
		// The child whose end reached the end of the fragmentainer.
		let lastFitting = null;
		let prevInFlow = null;
		let nextText = null;
		let linesBefore = 0;

		for (let i = this.#startIndex; i < children.length; i++) {
			const child = children[i];
			if (child === this.#trailing?.child) {
				if (child.isTableFooterGroup && i < children.length - 1 && this.#hasPlacedContent()) {
					yield* this.#layoutTrailing();
					this.#blockOffset += this.#tableSpacing;
					this.#trailing = null;
				}
				continue;
			}
			const childBreakToken = findChildBreakToken(breakToken, child);

			if (
				!childBreakToken &&
				breakToken &&
				(breakToken.hasSeenAllChildren || i < resumedThrough)
			) {
				continue;
			}

			if (child.isAbsolutelyPositioned) {
				yield* this.#layoutAbsoluteChild(child, childBreakToken);
				continue;
			}

			if (child.isFloating && this.#margins.collapses && this.#constraintSpace.blockFragmentationType !== FRAGMENTATION_NONE) {
				const forced = this.#forcedBreakBefore(child, {
					token: childBreakToken,
					isFirstInFlow: !placedInFlow && !this.#hasPlacedContent(),
					blockOffsetBeforeMargin: this.#blockOffset,
					prevInFlow: null,
				});
				if (forced) {
					this.#childBreakTokens.push(forced);
					break;
				}
				yield* this.#layoutFloat(child, childBreakToken);
				// A float that moved on whole takes its break on the page it lands on.
				const isPending = i >= resumedThrough || childBreakToken?.isBreakBefore;
				if (isForcedBreakValue(child.breakAfter) && isPending && !breakToken?.hasSeenAllChildren) {
					const last = this.#childBreakTokens.at(-1);
					const next = this.#moveToBoxAfter(i);
					if (!next) continue;
					if (last?.node === child && last.isBreakBefore) return this.#breakBetween(prevInFlow, next);
					this.#childBreakTokens.push(BlockBreakToken.createBreakBefore(next, true, child.breakAfter));
					break;
				}
				continue;
			}

			if (lastFitting && childBreakToken?.continuesInFlow) return this.#breakBetween(lastFitting, child);

			const floatGoesOn = childBreakToken
				? !resumedSpanner(breakToken)
				: this.#childBreakTokens.some((token) => token.isDeferred);
			if (child.isColumnSpanner && floatGoesOn) {
				this.#childBreakTokens.push(childBreakToken ?? BlockBreakToken.createBreakBefore(child, true, "column"));
				break;
			}

			// isBreakBefore means "pushed to this fragmentainer, lay out fresh"
			const effectiveChildBreakToken = childBreakToken?.isBreakBefore ? null : childBreakToken;

			// A child past its block-end continues only for overflow in a
			// parallel flow (§2.1): it takes no extent and no margins here, and
			// the flow goes on to the next sibling.
			if (effectiveChildBreakToken?.isAtBlockEnd) {
				const constraintSpace = this.#buildChildConstraint(this.#remainingSpace(child), 0);
				const isPushed = lastFitting !== null || this.#constraintSpace.isFullyReserved;
				const offered = yield new LayoutOffer(
					child,
					constraintSpace,
					effectiveChildBreakToken,
					() => isPushed,
				);
				if (offered && !offered.isPushed && !offered.fragment) {
					this.#leaveOut(child, constraintSpace, offered.breakToken);
				} else if (isPushed) {
					if (offered?.fragment) handlers.discardLayout(child);
					this.#childBreakTokens.push(effectiveChildBreakToken);
				} else {
					// Only its overflow continues, in a flow parallel to the content
					// after it (§2.1): having no extent, it advances nothing.
					const result = offered ??
						(yield new LayoutRequest(child, constraintSpace, effectiveChildBreakToken));
					result.fragment.blockOffset = this.#blockOffset;
					this.#childFragments.push(result.fragment);
					if (result.breakToken) this.#childBreakTokens.push(result.breakToken);
				}
				prevInFlow = child;
				continue;
			}

			const isFirstInFlow = !placedInFlow;
			const bodyMarginOffset = this.#margins.bodyMarginOffset;

			// Margin collapsing: sibling collapse and through-collapse —
			// delegated to MarginState.
			const { marginDelta, collapsedThrough, consumedPrevMarginEnd } = this.#margins.computeMarginBefore(child, {
				isFirstInLoop: isFirstInFlow,
				isFirstFragment: !breakToken,
				isForcedBreak: !!childBreakToken?.isForcedBreak,
			});

			const blockOffsetBeforeMargin = this.#blockOffset;
			// Column flex row gap: a gutter precedes every item but the first
			// placed here, and is dropped with the margin at a break.
			this.#blockOffset += marginDelta + (isFirstInFlow ? 0 : this.#childGap);

			this.#placeBesideFloats(child);
			const continuesText = child === nextText;
			if (!continuesText) linesBefore = 0;
			const remainingSpace = this.#remainingSpace(child);
			const collapseAdj = this.#margins.collapseAdjustment(
				collapsedThrough,
				!!effectiveChildBreakToken,
			);
			const marginOverflowed = this.#clearsPushedFloat(child) || this.#marginOverflowedFragmentainer();
			const childConstraint = this.#buildChildConstraint(remainingSpace, collapseAdj);
			childConstraint.floatContext = this.#floatContext;
			// CSS Flexbox §4: a flex item establishes a formatting context.
			childConstraint.isNewFormattingContext = node.isFlexContainer;
			childConstraint.collapsedThrough = collapseAdj;
			childConstraint.linesBefore = linesBefore;
			childConstraint.openLine = this.#openLine;
			if (child.isInlineNode) childConstraint.linesAfter = this.#linesAfter(i);
			if (marginOverflowed) childConstraint.availableBlockSize = 0;
			const isWaiting = !!childBreakToken?.isDeferred;
			const { isFullyReserved } = this.#constraintSpace;

			const isTaken = this.#constraintSpace.isBreakBeforeTaken && child === edgeChild(node);
			childConstraint.isBreakBeforeTaken = isTaken || !!childBreakToken;
			childConstraint.isAtTableBreak = this.#childFragments.length === 0 &&
				(node.isTable ? !!breakToken : this.#constraintSpace.isAtTableBreak);
			const position = {
				token: childBreakToken,
				isTaken,
				isFirstInFlow,
				marginOverflowed,
				blockOffsetBeforeMargin,
				prevInFlow,
			};
			// Lines of text belong to the box around them, which handlers have seen.
			const offered = child.isInlineNode ? null : yield new LayoutOffer(
				child,
				childConstraint,
				isWaiting ? childBreakToken : effectiveChildBreakToken,
				lastFitting ? () => true : (space) => {
					const room = space === childConstraint ? remainingSpace : space.availableBlockSize;
					const isTooTall = this.#isTooTallToPlace(child, effectiveChildBreakToken, room);
					return this.#breakBefore(child, position, isTooTall) !== null;
				},
			);
			const placed = offered?.fragment ? offered : null;
			const isForced = !placed && !!offered?.breakToken && this.#forcedBreakBefore(child, position) !== null;
			const isLeftOut = offered !== null && !placed && !offered.isPushed && !isForced;
			const isTooTall = !!offered?.isPushed ||
				this.#isTooTallToPlace(child, effectiveChildBreakToken, remainingSpace, placed);
			const isStillWaiting =
				isWaiting && (lastFitting || marginOverflowed || isFullyReserved || isTooTall);
			if (isLeftOut || isStillWaiting) {
				this.#blockOffset = blockOffsetBeforeMargin;
				this.#margins.restoreMarginBefore(consumedPrevMarginEnd, bodyMarginOffset);
				if (placed) handlers.discardLayout(child);
				if (isLeftOut) this.#leaveOut(child, childConstraint, offered.breakToken);
				else this.#childBreakTokens.push(childBreakToken);
				continue;
			}
			if (lastFitting && !this.#forcedBreakBefore(child, position)) {
				this.#blockOffset = blockOffsetBeforeMargin;
				if (placed) handlers.discardLayout(child);
				return this.#breakBetween(lastFitting, child);
			}
			const outgoing = this.#breakBefore(child, position, isTooTall);
			if (outgoing) {
				if (placed) handlers.discardLayout(child);
				this.#blockOffset = blockOffsetBeforeMargin;
				this.#margins.restoreMarginBefore(consumedPrevMarginEnd, bodyMarginOffset);
				if (!isFullyReserved && !outgoing.isForcedBreak) return this.#breakBetween(prevInFlow, child);
				this.#childBreakTokens.push(outgoing);
				break;
			}
			placedInFlow = true;

			const nextChild = i < children.length - 1 ? children[i + 1] : null;

			// Breaking before a deferred child would drop the place of the
			// siblings that carried on past it.
			if (i >= resumedThrough && !continuesText) this.#updateBestEarlyBreak(prevInFlow, child);

			const result = placed ??
				(yield new LayoutRequest(child, childConstraint, effectiveChildBreakToken));
			// CSS Fragmentation §2.1/§4.3: forced breaks override avoidance only
			// when no independent in-flow branch still has an unforced break.
			const isForcedInside = hasOnlyForcedInFlowBreaks(result.breakToken);

			if (isWaiting && result.breakToken?.continuesInFlow) {
				const isPoorBreak = result.fragment.blockSize === 0 ||
					(!isForcedInside && this.#scoreForParent(this.#childBreakScore(result)) > BreakScore.PERFECT);
				if (isPoorBreak && !effectiveChildBreakToken && this.#hasContentAbove()) {
					this.#blockOffset = blockOffsetBeforeMargin;
					this.#margins.restoreMarginBefore(consumedPrevMarginEnd, bodyMarginOffset);
					handlers.discardLayout(child);
					this.#childBreakTokens.push(childBreakToken);
					placedInFlow = !isFirstInFlow;
					continue;
				}
				// The siblings after it are already underway.
				result.breakToken.isDeferred = true;
			}

			const isUnplaced =
				result.breakToken?.continuesInFlow &&
				result.fragment.blockSize === 0 &&
				!effectiveChildBreakToken &&
				!isForcedInside;
			// A zero-height prefix (e.g. an empty anchor) would still paint the
			// list marker. Resume the whole item with its first line.
			if (isUnplaced && child.display?.endsWith("list-item") && this.#hasContentAbove()) {
				this.#blockOffset = blockOffsetBeforeMargin;
				handlers.discardLayout(child);
				return this.#breakBetween(prevInFlow, child);
			}

			const truncatesMargin = (childMarginBefore) =>
				this.#margins.shouldTruncateChildMarginStart({
					isFirstChild: isFirstInFlow,
					hasBreakToken: !!breakToken,
					childMarginBefore,
					isForcedBreak: !!childBreakToken?.isForcedBreak,
				});
			if (truncatesMargin(child.marginBlockStart || 0)) {
				result.fragment.truncateMarginBlockStart = true;
			}
			if (truncatesMargin(collapseAdj)) {
				let inner = result.fragment;
				while (inner) {
					const first = firstThroughCollapseChild(inner.node);
					if (!first) break;
					inner = inner.childFragments.find(({ node }) => node === first);
					if (!inner) break;
					if ((inner.node.marginBlockStart || 0) !== 0) {
						inner.truncateMarginBlockStart = true;
					}
					if (inner.node.establishesBlockFormattingContext) break;
				}
			}

			result.fragment.blockOffset = this.#blockOffset;
			this.#childFragments.push(result.fragment);
			this.#blockOffset += result.fragment.blockSize;
			if (result.fragment.blockSize > 0) this.#openLine = 0;

			// CSS2 §8.3.1 §3.4: an in-flow, zero-height box with no border/padding
			// that does not establish a BFC self-collapses — its start+end margins
			// fold into the neighbours' set instead of advancing layout. Restricted
			// to collapsedThrough === 0 so the top through-collapse compensation
			// path stays the sole owner of that case.
			const selfCollapsing =
				!result.breakToken &&
				!effectiveChildBreakToken &&
				collapsedThrough === 0 &&
				this.#margins.collapses &&
				!child.establishesBlockFormattingContext &&
				isSelfCollapsing(child, result.fragment.blockSize);
			// A child at its block-end is complete as far as this flow goes:
			// only its overflow continues, in parallel (§2.1).
			const childBroke = !!result.breakToken?.continuesInFlow;
			this.#blockOffset -= this.#margins.applyAfterLayout(
				child,
				collapsedThrough,
				!!effectiveChildBreakToken,
				childBroke,
				{ selfCollapsing, appliedMarginStart: marginDelta, consumedPrevMarginEnd },
			);

			// Table border-spacing: gap between adjacent rows/sections.
			if (this.#tableSpacing > 0 && nextChild && !childBroke) {
				this.#blockOffset += this.#tableSpacing;
			}

			if (result.breakToken && !childBroke) {
				this.#childBreakTokens.push(result.breakToken);
			} else if (result.breakToken) {
				// A violating child break (orphans/widows, or any break inside a
				// break-inside:avoid container) can be improved by breaking at an
				// earlier Class A breakpoint — retry there when one scored better.
				// With nothing of the child placed, the break is the one before it.
				if (!isForcedInside) {
					const score = Math.max(
						this.#childBreakScore(result),
						isUnplaced ? this.#scoreBreakBetween(prevInFlow, child) : BreakScore.PERFECT,
					);
					if (this.#hasBetterBreak(score)) return child;
					this.#breakScore = this.#scoreForParent(score);
				}
				this.#childBreakTokens.push(result.breakToken);
				break;
			}
			// `float` has no effect on flex items.
			if (!child.isOutOfFlow || (child.isFloating && !this.#margins.collapses)) prevInFlow = child;

			// Siblings that carried on past a deferred child are past its break.
			const canBreakAfter = nextChild && i >= resumedThrough && !breakToken?.hasSeenAllChildren;
			const breakAfter = canBreakAfter ? propagatedBreakAfter(child) : null;
			if (breakAfter) {
				const breakChild = this.#moveToBoxAfter(i);
				if (!breakChild) continue;

				this.#childBreakTokens.push(
					BlockBreakToken.createBreakBefore(breakChild, true, breakAfter),
				);
				break;
			}
			nextText = child.isInlineNode ? this.#textAfter(i).next().value : null;
			if (nextText && result.fragment.childFragments.length > 0) {
				const shared = this.#sharedLines(child, nextText);
				linesBefore += result.fragment.childFragments.length - shared;
				if (shared) this.#openLine = result.fragment.childFragments.at(-1).blockSize;
				this.#blockOffset -= this.#openLine;
			}
			// A box taken out of flow needs no room, so handlers still see
			// the children up to the next one that stays in flow.
			if (this.#fragmentainerExhausted()) lastFitting = child;
		}
	}
}

function holdsAbsoluteBox(fragments) {
	return fragments.some(
		(fragment) => (fragment.isAbsolute && fragment.blockSize > 0) || holdsAbsoluteBox(fragment.childFragments),
	);
}

function measuredPageStart(element, axes) {
	return axes.blockStart((element.getRootNode().host ?? element.ownerDocument.body).getBoundingClientRect());
}
