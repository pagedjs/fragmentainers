import { isAvoidBreakValue } from "./tokens.js";

/** @import { LayoutNode } from "../layout/layout-node-base.js" */

/**
 * Lower scores win, with ties going to the later breakpoint.
 */
export const BreakScore = {
	PERFECT: 0,
	VIOLATING_ORPHANS_WIDOWS: 1,
	VIOLATING_BREAK_AVOID: 2,
	LAST_RESORT: 3,
};

/**
 * Early break — a breakpoint between two children of a box, recorded while
 * the box is laid out in case the break at the end of the space is worse.
 *
 * @returns {EarlyBreak} Early-break candidate
 */
export class EarlyBreak {
	/**
	 * @param {LayoutNode} node - The child after the breakpoint
	 * @param {number} score - BreakScore value
	 */
	constructor(node, score) {
		this.node = node;
		this.score = score;
	}
}

/**
 * Returns true if `a` should replace `b` as the recorded early break.
 *
 * A lower score is better. Candidates arrive in document order, so an equal
 * score also wins: the later breakpoint puts more content on the fragmentainer
 * for the same appeal. Keeping the earlier one would strand the space between
 * them. Matches Blink's `ContainerFragmentBuilder::UpdateEarlyBreak`, which
 * replaces unless the stored candidate has strictly better appeal.
 *
 * @param {EarlyBreak|null} a - New candidate
 * @param {EarlyBreak|null} b - Recorded candidate
 * @returns {boolean} Whether the new candidate should replace the recorded one
 */
export function isBetterBreak(a, b) {
	if (!a) return false;
	if (!b) return true;
	return a.score <= b.score;
}

/**
 * Evaluate the break score for a Class A break between siblings.
 * Checks break-after on the previous sibling and break-before on the next.
 *
 * @param {LayoutNode|null} prevChild - Child before the break
 * @param {LayoutNode} nextChild - Child after the break
 * @param {string} [blockFragmentationType] - Active fragmentation context
 * @returns {number} BreakScore value
 */
export function scoreClassABreak(prevChild, nextChild, blockFragmentationType = "page") {
	if (isAvoidBreakValue(nextChild.breakBefore, blockFragmentationType)) {
		return BreakScore.VIOLATING_BREAK_AVOID;
	}
	if (prevChild && isAvoidBreakValue(prevChild.breakAfter, blockFragmentationType)) {
		return BreakScore.VIOLATING_BREAK_AVOID;
	}
	return BreakScore.PERFECT;
}

/**
 * Check if the parent has break-inside: avoid (or context-appropriate
 * avoid-page/avoid-column/avoid-region). If so, any break inside
 * degrades the score.
 *
 * @param {LayoutNode} node - Parent containing the break
 * @param {number} score - Current BreakScore value
 * @param {string} [blockFragmentationType] - Active fragmentation context
 * @returns {number} Adjusted BreakScore value
 */
export function applyBreakInsideAvoid(node, score, blockFragmentationType = "page") {
	if (
		isAvoidBreakValue(node.breakInside, blockFragmentationType) &&
		score < BreakScore.VIOLATING_BREAK_AVOID
	) {
		return BreakScore.VIOLATING_BREAK_AVOID;
	}
	return score;
}
