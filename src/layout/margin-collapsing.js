/**
 * Margin collapsing — CSS2 §8.3.1 and CSS Fragmentation L3 §5.2.
 *
 * Adopts the LayoutNG MarginStrut concept: positive and negative margins
 * are tracked separately and resolved via max(positive) + min(negative).
 *
 * MarginState is the main entry point — instantiate one per block container
 * layout and call its methods at the documented points in the child loop.
 */

/**
 * Tracks the largest positive and most-negative margins in a collapsing set.
 * Adopted from LayoutNG's margin strut pattern.
 *
 * CSS2 §8.3.1 collapse resolution:
 *   all positive  → max(positive margins)
 *   all negative  → min(negative margins)  (most negative)
 *   mixed         → max(positives) + min(negatives)
 *
 * @returns {MarginStrut} Empty collapsing margin set
 */
export class MarginStrut {
	positiveMargin = 0;
	negativeMargin = 0;

	append(margin) {
		if (margin > 0) {
			this.positiveMargin = Math.max(this.positiveMargin, margin);
		} else if (margin < 0) {
			this.negativeMargin = Math.min(this.negativeMargin, margin);
		}
	}

	resolve() {
		return this.positiveMargin + this.negativeMargin;
	}
}

/**
 * Collapse two margins per CSS2 §8.3.1.
 * Convenience wrapper for the common two-margin case (e.g. speculative layout).
 *
 * @param {number} a
 * @param {number} b
 * @returns {number} The collapsed margin value
 */
export function collapseMargins(a, b) {
	if (a >= 0 && b >= 0) return Math.max(a, b);
	if (a <= 0 && b <= 0) return Math.min(a, b);
	return a + b;
}

/**
 * CSS2 §8.3.1 §3.4: a box "self-collapses" (its block-start and block-end
 * margins collapse through each other and join its neighbors' collapsing set)
 * when it has zero used block-size and no block-start/end border or padding —
 * i.e. nothing separates its two margins. `laidOutBlockSize` is the child
 * fragment's measured blockSize, known only after layout. A non-zero height,
 * non-zero min-height, or border/padding all yield blockSize > 0 or fail the
 * border/padding test here. BFC roots are excluded by the caller.
 *
 * @param {Object} node
 * @param {number} laidOutBlockSize
 * @returns {boolean}
 */
export function isSelfCollapsing(node, laidOutBlockSize) {
	if (laidOutBlockSize !== 0) return false;
	if ((node.borderBlockStart || 0) !== 0 || (node.borderBlockEnd || 0) !== 0) return false;
	if ((node.paddingBlockStart || 0) !== 0 || (node.paddingBlockEnd || 0) !== 0) return false;
	return true;
}

function firstInFlowChild(node) {
	const children = node.children;
	if (!children) return null;
	for (const c of children) {
		if (c.isOutOfFlow) continue;
		return c;
	}
	return null;
}

function lastInFlowChild(node) {
	const children = node.children;
	if (!children) return null;
	for (let i = children.length - 1; i >= 0; i--) {
		if (children[i].isOutOfFlow) continue;
		return children[i];
	}
	return null;
}

/**
 * Walk the through-collapse chain starting from `node`, collecting margins
 * from first children that escape through nodes with no border/padding.
 *
 * CSS2 §8.3.1 / §3.2: a parent's margin-block-start collapses with its
 * first child's margin-block-start when the parent has no border-block-start,
 * no padding-block-start and no list marker line above the child. This
 * repeats recursively.
 *
 * @param {Object} node - LayoutNode to walk
 * @returns {number[]} Margins from the through-collapse chain (may be empty)
 */
export function collectThroughMargins(node) {
	// A BFC root does not margin-collapse with its in-flow children, so nothing
	// collapses up through it (CSS2 §8.3.1, §4.2).
	if (node.establishesBlockFormattingContext) return [];
	const margins = [];
	let current = node;
	while (
		(current.paddingBlockStart || 0) === 0 &&
		(current.borderBlockStart || 0) === 0 &&
		(current.markerLineBlockSize || 0) === 0
	) {
		const first = firstInFlowChild(current);
		if (!first) break;
		const m = first.marginBlockStart || 0;
		if (m !== 0) margins.push(m);
		// The first child's own margin collapses up, but if it establishes a
		// BFC we must not descend into its subtree.
		if (first.establishesBlockFormattingContext) break;
		current = first;
	}
	return margins;
}

/**
 * End-side mirror of collectThroughMargins: the block-end margin that collapses
 * up through `node` via its last in-flow child chain (CSS2 §8.3.1 §3.3). At
 * each level requires auto block-size, min-height 0, no block-end
 * border/padding, and a non-BFC node; a BFC last child's own margin-end is
 * collected but its subtree is not descended into.
 *
 * @param {Object} node
 * @returns {number} The collapsed end margin (max positives + min negatives)
 */
export function collectThroughMarginEnd(node) {
	if (node.establishesBlockFormattingContext) return 0;
	let result = 0;
	let current = node;
	while (
		(current.paddingBlockEnd || 0) === 0 &&
		(current.borderBlockEnd || 0) === 0 &&
		current.hasAutoBlockSize &&
		!current.hasMinBlockSize
	) {
		const last = lastInFlowChild(current);
		if (!last) break;
		result = collapseMargins(result, last.marginBlockEnd || 0);
		if (last.establishesBlockFormattingContext) break;
		current = last;
	}
	return result;
}

/**
 * Tracks margin collapsing state during a single block container layout pass.
 *
 * Encapsulates CSS2 §8.3.1 (sibling collapse, through-collapse) and
 * CSS Fragmentation L3 §5.2 (margin truncation at fragmentation breaks).
 *
 * Usage: create one instance per BlockContainerAlgorithm pass, then call
 * methods at the documented points in the child loop.
 *
 * @param {number} [bodyMarginBlockStart] - First-page body margin
 * @returns {MarginState} Margin-collapsing state
 */
export class MarginState {
	/** Margin-end of previous sibling, pending collapse with next sibling */
	#prevMarginEnd = 0;
	/** Margin-end of the last placed child (for truncation marking) */
	#lastPlacedMarginEnd = 0;
	/** Body/slot margin-block-start for first-page collapsing */
	#bodyMarginBlockStart = 0;
	/**
	 * What the body margin adds above the first child's own collapsed margin,
	 * or null before a first child on the first fragment is placed. The
	 * rendered fragment-container is a layout-contained box, so the browser
	 * draws its margin and the child's side by side instead of collapsing
	 * them; the compositor gives the container only this remainder.
	 * @type {number|null}
	 */
	bodyMarginOffset = null;

	/**
	 * False for a flow of flex items: each establishes an independent
	 * formatting context, so sibling margins add up and nothing collapses
	 * through an item (CSS Flexbox §3).
	 */
	#collapses = true;

	/**
	 * @param {number} [bodyMarginBlockStart=0] - Body margin for first-page
	 *   collapsing. Collapses with the first child's margin per CSS2 §8.3.1.
	 * @param {boolean} [collapses=true] - Whether the children's margins collapse
	 */
	constructor(bodyMarginBlockStart = 0, collapses = true) {
		this.#bodyMarginBlockStart = bodyMarginBlockStart;
		this.#collapses = collapses;
	}

	/** @returns {boolean} Whether the children's margins collapse */
	get collapses() {
		return this.#collapses;
	}

	/**
	 * Compute the margin contribution before laying out a child.
	 *
	 * Builds a MarginStrut from the child's own margin, any through-collapsed
	 * margins, and the previous sibling's margin-end. Resolves the strut to
	 * produce the margin delta for blockOffset.
	 *
	 * Cases:
	 * 1. isFirstInLoop && isFirstFragment → first child on first fragment → add margin
	 * 2. !isFirstInLoop → sibling → collapse with previous sibling's margin-end
	 * 3a. isFirstInLoop && !isFirstFragment && isForcedBreak
	 *     → continuation after Class A (forced) break → PRESERVE margin (CSS Frag L3 §5.2)
	 * 3b. isFirstInLoop && !isFirstFragment (otherwise) → continuation after Class C (unforced) break
	 *     → truncate margin (handled by truncateMarginBlockStart flag on compositor)
	 *
	 * @param {Object} child - The child layout node
	 * @param {Object} params
	 * @param {boolean} params.isFirstInLoop - First child being laid out this pass (i === startIndex)
	 * @param {boolean} params.isFirstFragment - No break token on the container
	 * @param {boolean} [params.isForcedBreak] - true if the child arrives via a forced (Class A) break token
	 * @returns {{
	 *   marginDelta: number,     - amount to add to blockOffset
	 *   collapsedThrough: number - through-collapse compensation value (for collapseAdj)
	 * }}
	 */
	computeMarginBefore(child, {
		isFirstInLoop,
		isFirstFragment,
		isForcedBreak = false,
	}) {
		const throughMargins = this.#collapses ? collectThroughMargins(child) : [];

		// Build strut with child's own margin + all through-collapsed margins
		const strut = new MarginStrut();
		strut.append(child.marginBlockStart || 0);
		for (const m of throughMargins) strut.append(m);

		// Compute what the child's own layout will add for collapseAdj.
		// This is the strut resolution of the through-margins alone — the
		// amount that will be added again inside the child when it processes
		// its own first grandchild.
		let collapsedThrough = 0;
		if (throughMargins.length > 0) {
			const throughStrut = new MarginStrut();
			for (const m of throughMargins) throughStrut.append(m);
			collapsedThrough = throughStrut.resolve();
		}

		let marginDelta = 0;
		// The previous sibling's end margin that this child's start collapses
		// with — captured before it is zeroed so a self-collapsing child can
		// re-fold it into the carried set (CSS2 §8.3.1 §3.5).
		let consumedPrevMarginEnd = 0;

		if (isFirstInLoop && isFirstFragment) {
			// First child on first fragment. The body margin (slot margin from
			// UA defaults) collapses with the child's margin per CSS2 §8.3.1.
			// The child's margin is preserved: in paged/fragmented output the
			// browser renders the collapsed margin inside the fragmentainer,
			// so the engine must account for it.
			const hasBodyMargin = this.#bodyMarginBlockStart > 0;
			const childMargin = strut.resolve();
			if (hasBodyMargin) strut.append(this.#bodyMarginBlockStart);
			marginDelta = strut.resolve();
			if (hasBodyMargin) this.bodyMarginOffset = marginDelta - childMargin;
		} else if (!isFirstInLoop) {
			// Adjacent siblings: collapse margins via strut
			consumedPrevMarginEnd = this.#prevMarginEnd;
			if (this.#collapses) {
				strut.append(this.#prevMarginEnd);
				marginDelta = strut.resolve();
			} else {
				marginDelta = this.#prevMarginEnd + strut.resolve();
			}
			this.#prevMarginEnd = 0; // consumed by collapsing
		} else if (isForcedBreak) {
			// Continuation first child after a Class A (forced) break.
			// Per CSS Frag L3 §5.2 margins adjoining forced breaks are preserved,
			// so the browser renders the child's margin-block-start at the top of
			// the new fragmentainer. Reserve it in blockOffset so the engine's
			// available space matches the DOM.
			marginDelta = strut.resolve();
		}
		// else: continuation after Class C (unforced) break → marginDelta stays 0
		//       (truncation marked by compositor via truncateMarginBlockStart)

		return { marginDelta, collapsedThrough, consumedPrevMarginEnd };
	}

	/**
	 * Undo computeMarginBefore() when the child is left out.
	 *
	 * @param {number} consumedPrevMarginEnd
	 * @param {number|null} bodyMarginOffset
	 * @returns {void}
	 */
	restoreMarginBefore(consumedPrevMarginEnd, bodyMarginOffset) {
		this.#prevMarginEnd = consumedPrevMarginEnd;
		this.bodyMarginOffset = bodyMarginOffset;
	}

	/**
	 * Compute the collapse adjustment for the child's constraint space.
	 *
	 * When through-collapse is active, the parent already counted the
	 * through-margins in blockOffset. The child's own layout will also
	 * add them. Compensate by giving the child more space and adjusting
	 * its perceived position in the fragmentainer.
	 *
	 * @param {number} collapsedThrough - from computeMarginBefore result
	 * @param {boolean} isResumingChild - true if the child has an effective break token
	 * @returns {number} collapseAdj - add to availableBlockSize, subtract from blockOffsetInFragmentainer
	 */
	collapseAdjustment(collapsedThrough, isResumingChild) {
		return collapsedThrough !== 0 && !isResumingChild ? collapsedThrough : 0;
	}

	/**
	 * Update state after a child's layout result is received.
	 *
	 * @param {Object} child - The child layout node
	 * @param {number} collapsedThrough - from computeMarginBefore result
	 * @param {boolean} isResumingChild - true if the child had an effective break token
	 * @param {boolean} [childBroke=false] - true if the child produced a break token
	 * @param {Object} [ctx={}] - self-collapse context
	 * @param {boolean} [ctx.selfCollapsing=false] - child self-collapsed (zero height, no border/padding)
	 * @param {number} [ctx.appliedMarginStart=0] - the marginDelta the caller already added for this child
	 * @param {number} [ctx.consumedPrevMarginEnd=0] - the previous sibling's end margin this child's start collapsed with
	 * @returns {number} amount to subtract from blockOffset (through-collapse compensation)
	 */
	applyAfterLayout(child, collapsedThrough, isResumingChild, childBroke = false, ctx = {}) {
		const { selfCollapsing = false, appliedMarginStart = 0, consumedPrevMarginEnd = 0 } = ctx;
		const ownMarginEnd = child.marginBlockEnd || 0;
		// CSS2 §8.3.1: last child's margin-end collapses through the parent
		// when the parent has no block-end border/padding. Only applies when
		// the child completed (no break token) — broken elements don't emit
		// trailing margins.
		const throughMarginEnd =
			!childBroke && this.#collapses ? (child.collapsedMarginBlockEnd || 0) : 0;

		if (selfCollapsing) {
			// CSS2 §8.3.1 §3.4/§3.5: the box occupies no space; its block-start
			// and block-end margins collapse through and join the set already
			// carried from the previous sibling. Resolve {prevEnd, start, end} as
			// one strut so the NEXT sibling collapses against the full set once,
			// and back out the start margin the caller advanced (the box adds no
			// layout extent — caller applies `blockOffset -= return`).
			const strut = new MarginStrut();
			strut.append(consumedPrevMarginEnd);
			strut.append(child.marginBlockStart || 0);
			strut.append(ownMarginEnd);
			strut.append(throughMarginEnd);
			const set = strut.resolve();
			this.#prevMarginEnd = set;
			this.#lastPlacedMarginEnd = set;
			return appliedMarginStart;
		}

		// Fold own + through end margins into one collapsing-set value
		// (max positives + min negatives), not a bare max — CSS2 §8.3.1 §5.
		this.#prevMarginEnd = collapseMargins(ownMarginEnd, throughMarginEnd);
		this.#lastPlacedMarginEnd = this.#prevMarginEnd;

		let subtract = 0;
		// Top through-collapse
		if (collapsedThrough !== 0 && !isResumingChild) {
			subtract += collapsedThrough;
		}
		// Bottom through-collapse: trailingMargin already added the last
		// child's margin to blockSize inside the parent. Subtract it here
		// so it's only counted via prevMarginEnd for the next sibling.
		// Sign-agnostic: a negative through-margin must be backed out too —
		// the caller applies `#blockOffset -= subtract`, so subtracting a
		// negative correctly re-adds it.
		if (throughMarginEnd !== 0) {
			subtract += throughMarginEnd;
		}
		return subtract;
	}

	/**
	 * Compute the trailing margin to add after the loop.
	 * The last child's margin-end was deferred for collapsing with the
	 * next sibling. Add it when no break follows, or when the break is
	 * a Class A (forced) break — forced-break margins are preserved per
	 * CSS Fragmentation L3 §5.2.
	 *
	 * @param {boolean} hasBreak - true if a break token was produced
	 * @param {boolean} hasChildren - true if any child fragments were placed
	 * @param {boolean} [isForcedBreak] - true if the pending break is forced
	 * @returns {number} trailing margin to add to blockOffset
	 */
	trailingMargin(hasBreak, hasChildren, isForcedBreak = false) {
		if (this.#prevMarginEnd === 0 || !hasChildren) return 0;
		if (!hasBreak) return this.#prevMarginEnd;
		if (isForcedBreak) return this.#prevMarginEnd;
		return 0;
	}

	/**
	 * Check if the last placed child's margin-end should be truncated
	 * at a break boundary (CSS Fragmentation L3 §5.2). Truncation applies
	 * only to Class C (unforced) breaks — margins adjoining Class A
	 * (forced) breaks are preserved.
	 *
	 * @param {boolean} hasBreak - true if there are pending break tokens
	 * @param {boolean} [isForcedBreak] - true if the pending break is forced
	 * @returns {boolean}
	 */
	shouldTruncateLastChildMarginEnd(hasBreak, isForcedBreak = false) {
		if (!hasBreak || this.#lastPlacedMarginEnd <= 0) return false;
		if (isForcedBreak) return false;
		return true;
	}

	/**
	 * Check if a child's margin-start should be truncated at a break boundary.
	 * Applies to the first child in a continuation fragment (not after forced breaks).
	 *
	 * @param {Object} params
	 * @param {boolean} params.isFirstChild - true if this is the first child laid out
	 * @param {boolean} params.hasBreakToken - true if the container has a break token (continuation)
	 * @param {number} params.childMarginBefore - the child's raw margin-block-start
	 * @param {boolean} params.isForcedBreak - true if the child break token is from a forced break
	 * @returns {boolean}
	 */
	shouldTruncateChildMarginStart({ isFirstChild, hasBreakToken, childMarginBefore, isForcedBreak }) {
		return isFirstChild && hasBreakToken && childMarginBefore > 0 && !isForcedBreak;
	}
}
