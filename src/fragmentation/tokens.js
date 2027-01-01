/** @import { LayoutNode } from "../layout/layout-node-base.js" */

export const BREAK_TOKEN_BLOCK = "block";
export const BREAK_TOKEN_INLINE = "inline";

// U+2010 HYPHEN — the spec default glyph rendered at a hyphenated break
// when `hyphenate-character: auto`. Used as a fallback anywhere a concrete
// glyph is required but the computed value is unavailable.
export const DEFAULT_HYPHEN = "\u2010";

/**
 * Base break token — continuation token for layout.
 * When a node's content doesn't fit in the current fragmentainer,
 * the layout algorithm produces a fragment and attaches a break token
 * to resume layout in the next fragmentainer.
 *
 * @returns {BreakToken} Layout continuation token
 */
export class BreakToken {
	/**
	 * @param {"block"|"inline"} type - Token kind
	 * @param {LayoutNode} node - Continuation node
	 */
	constructor(type, node) {
		this.type = type;
		this.node = node;
		/** The next fragmentainer starts this node from the beginning. */
		this.isBreakBefore = false;
		this.isForcedBreak = false;
		/**
		 * A handler moved this node, or one inside it, to the next
		 * fragmentainer. The content after it carried on without it.
		 */
		this.isDeferred = false;
		/**
		 * CSS break value retained for page-side selection.
		 * @type {string|null}
		 */
		this.forcedBreakValue = null;
		this.isRepeated = false;
		/**
		 * CSS Fragmentation §2.1: the box has consumed its full extent.
		 * Remaining descendants resume as overflow without repeating the
		 * box's extent or decorations.
		 */
		this.isAtBlockEnd = false;
		/**
		 * Every in-flow child has been laid out. Without child tokens or
		 * `isAtBlockEnd`, the box's own block size still continues (§5.3).
		 */
		this.hasSeenAllChildren = false;
		/**
		 * The content before the break was laid out without a float that is
		 * still in the measured content.
		 */
		this.followsRemovedFloat = false;
	}

	/**
	 * The box's own block-size is what continues: it resumes with its extent,
	 * its block-end decorations and the rest of its in-flow content.
	 */
	get continuesOwnBox() {
		return !this.isAtBlockEnd;
	}

	/** An absolutely positioned node continues in a flow parallel to the content after it (§2.1). */
	get isAbsolute() {
		return !!this.node?.isAbsolutelyPositioned;
	}

	/**
	 * The box continues, and the content after it waits for the rest of it.
	 */
	get continuesInFlow() {
		return this.continuesOwnBox && !this.isDeferred && !this.isAbsolute;
	}

	/**
	 * Whether `other` resumes layout at the same place with the same state.
	 * Compares the fields the token declares, so an ad-hoc property a caller
	 * hung on one token does not make two otherwise identical tokens differ.
	 *
	 * @param {BreakToken} other
	 * @returns {boolean}
	 */
	equals(other) {
		return (
			this.type === other.type &&
			this.node === other.node &&
			this.isBreakBefore === other.isBreakBefore &&
			this.isForcedBreak === other.isForcedBreak &&
			this.forcedBreakValue === other.forcedBreakValue &&
			this.isDeferred === other.isDeferred &&
			this.isRepeated === other.isRepeated &&
			this.isAtBlockEnd === other.isAtBlockEnd &&
			this.hasSeenAllChildren === other.hasSeenAllChildren &&
			this.followsRemovedFloat === other.followsRemovedFloat
		);
	}
}

// The same value, or the same own keys with identical values. Non-primitives
// compare by reference: a rebuilt object is a difference even if it holds
// the same data.
function dataEqual(left, right) {
	if (Object.is(left, right)) return true;
	if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
	const leftKeys = Object.keys(left);
	if (leftKeys.length !== Object.keys(right).length) return false;
	for (const key of leftKeys) {
		if (!Object.hasOwn(right, key)) return false;
		if (!Object.is(left[key], right[key])) return false;
	}
	return true;
}

/**
 * Block break token — for block-level nodes (the primary break token type).
 *
 * Key invariants:
 * - consumedBlockSize is cumulative across ALL previous fragments: the
 *   box's own extent placed so far, less the insets box-decoration-break:
 *   clone repeats on them (CSS Fragmentation §5.4), which lie outside the
 *   box's block-size. Once the box is at its block-end it equals the box's
 *   whole extent; overflow continuing in parallel (§2.1) adds nothing to it.
 * - childBreakTokens form a sparse tree mirroring the CSS box tree
 * - sequenceNumber increments per fragment (0, 1, 2, ...)
 *
 * @returns {BlockBreakToken} Block continuation token
 */
export class BlockBreakToken extends BreakToken {
	/**
	 * @param {LayoutNode} node - Block continuation node
	 */
	constructor(node) {
		super(BREAK_TOKEN_BLOCK, node);
		this.consumedBlockSize = 0;
		this.sequenceNumber = 0;
		/** @type {BreakToken[]} */
		this.childBreakTokens = [];
		/**
		 * Continuation state specific to the layout algorithm.
		 * @type {object|null}
		 */
		this.algorithmData = null;
		/** What a handler returned with the token, for the fragmentainer it resumes on. */
		this.data = null;
		/** Whether a handler laid the box out without its absolutely positioned children so far. */
		this.awaitsAbsoluteChildren = false;
	}

	/**
	 * The box's extent is complete but descendants overflowing its block-end
	 * continue in a parallel flow (§2.1). It resumes with no extent and no
	 * decorations, carrying only that flow.
	 */
	get continuesAsOverflow() {
		return this.isAtBlockEnd && this.childBreakTokens.length > 0;
	}

	/**
	 * The whole subtree finished on an earlier fragmentainer while a parallel
	 * flow continued. Nothing is rendered for it, but a box beside a sibling
	 * that continues stays, so the track it holds does not collapse.
	 */
	get isComplete() {
		return this.isAtBlockEnd && this.childBreakTokens.length === 0;
	}

	/**
	 * Whether `other` resumes block layout at the same place with the same
	 * state, comparing the child token tree pairwise.
	 *
	 * `data` and `algorithmData` are compared shallowly: same own keys, each value
	 * identical under `Object.is`. Whoever nests state inside an
	 * object, Map or Set there gets no comparison of the nested contents —
	 * two runs that rebuild it are unequal, and two runs that share it are
	 * equal whatever it now holds.
	 *
	 * @param {BlockBreakToken} other
	 * @returns {boolean}
	 */
	equals(other) {
		if (!super.equals(other)) return false;
		if (this.consumedBlockSize !== other.consumedBlockSize) return false;
		if (this.sequenceNumber !== other.sequenceNumber) return false;
		if (this.awaitsAbsoluteChildren !== other.awaitsAbsoluteChildren) return false;
		if (this.childBreakTokens.length !== other.childBreakTokens.length) return false;
		for (let i = 0; i < this.childBreakTokens.length; i++) {
			if (!this.childBreakTokens[i].equals(other.childBreakTokens[i])) return false;
		}
		return dataEqual(this.data, other.data) && dataEqual(this.algorithmData, other.algorithmData);
	}

	/**
	 * Break before a node — no fragment produced for this node.
	 * Used when a node doesn't fit and is pushed to the next fragmentainer,
	 * or when a forced break (break-before: page) is requested.
	 *
	 * @param {LayoutNode} node
	 * @param {boolean} [isForcedBreak=false]
	 * @param {string|null} [forcedBreakValue=null] - CSS break value, such as `left` or `right`.
	 * @returns {BlockBreakToken}
	 */
	static createBreakBefore(node, isForcedBreak = false, forcedBreakValue = null) {
		const token = new BlockBreakToken(node);
		token.isBreakBefore = true;
		token.isForcedBreak = isForcedBreak;
		if (forcedBreakValue) token.forcedBreakValue = forcedBreakValue;
		return token;
	}

	/**
	 * Copy a token for a child the content after it does not wait for. The
	 * original can belong to an earlier fragmentainer. A forced break it
	 * records has already been taken.
	 *
	 * @param {BreakToken} token
	 * @returns {BreakToken}
	 */
	static createDeferred(token) {
		return Object.assign(Object.create(Object.getPrototypeOf(token)), token, {
			isDeferred: true,
			isForcedBreak: false,
			forcedBreakValue: null,
		});
	}

	/**
	 * The incoming token hooks receive for the main flow's root on a
	 * fragmentainer after the end of its content.
	 *
	 * @param {LayoutNode} node
	 * @returns {BlockBreakToken}
	 */
	static createComplete(node) {
		const token = new BlockBreakToken(node);
		token.isAtBlockEnd = true;
		token.hasSeenAllChildren = true;
		return token;
	}

	/**
	 * For repeated content (table thead/tfoot in each fragmentainer).
	 * Paint-only — carries sequence number but no child tokens.
	 *
	 * @param {LayoutNode} node
	 * @param {number} sequenceNumber - Zero-based fragment index for this box.
	 * @returns {BlockBreakToken}
	 */
	static createRepeated(node, sequenceNumber) {
		const token = new BlockBreakToken(node);
		token.isRepeated = true;
		token.sequenceNumber = sequenceNumber;
		return token;
	}

	/**
	 * Break inside repeated content.
	 *
	 * @param {LayoutNode} node
	 * @param {number} sequenceNumber
	 * @param {number} consumedBlockSize - Cumulative extent in CSS pixels.
	 * @returns {BlockBreakToken}
	 */
	static createForBreakInRepeatedFragment(node, sequenceNumber, consumedBlockSize) {
		const token = new BlockBreakToken(node);
		token.isRepeated = true;
		token.sequenceNumber = sequenceNumber;
		token.consumedBlockSize = consumedBlockSize;
		return token;
	}
}

/**
 * Inline break token — for inline content (text, inline-level boxes).
 *
 * Content-addressed via itemIndex + textOffset into InlineItemsData.
 * Does NOT store pixel positions, line numbers, or geometry.
 * This makes it survive inline-size changes between fragmentainers.
 *
 * @returns {InlineBreakToken} Inline continuation token
 */
export class InlineBreakToken extends BreakToken {
	/**
	 * @param {LayoutNode} node - Inline continuation node
	 */
	constructor(node) {
		super(BREAK_TOKEN_INLINE, node);
		this.itemIndex = 0;
		/** UTF-16 offset into `inlineItemsData.textContent`. */
		this.textOffset = 0;
		this.flags = 0;
		/** Composition appends `hyphenateCharacter` to the preceding fragment. */
		this.isHyphenated = false;
		this.hyphenateCharacter = DEFAULT_HYPHEN;
		/**
		 * When true, the render layer trims one trailing space from the
		 * last text node of page N. Set by the layout layer when the
		 * break advanced past a collapsible line-end space.
		 */
		this.hasTrailingCollapsibleSpace = false;
	}

	/**
	 * Whether `other` resumes inline layout at the same content position with
	 * the same line-end state.
	 *
	 * @param {InlineBreakToken} other
	 * @returns {boolean}
	 */
	equals(other) {
		return (
			super.equals(other) &&
			this.itemIndex === other.itemIndex &&
			this.textOffset === other.textOffset &&
			this.flags === other.flags &&
			this.isHyphenated === other.isHyphenated &&
			this.hyphenateCharacter === other.hyphenateCharacter &&
			this.hasTrailingCollapsibleSpace === other.hasTrailingCollapsibleSpace
		);
	}
}

/**
 * Find a child's break token within a parent's break token.
 *
 * Anonymous boxes — grid rows, flex lines — have no layout node of their own
 * and borrow their container's, so two sibling fragments can carry the same
 * node. `taken` records the tokens already matched in one pass so the second
 * sibling does not resume from the first one's token.
 *
 * The column flow's fragment is folded into its container's fragment.
 * Its children still resume from the column flow's break token.
 *
 * @param {BlockBreakToken|null} parentBreakToken - Parent continuation token
 * @param {LayoutNode} childNode - Child to resume
 * @param {Set<BreakToken>|null} [taken] - Tokens already matched in this pass
 * @returns {BreakToken|null} Matching child token
 */
export function findChildBreakToken(parentBreakToken, childNode, taken = null) {
	if (!parentBreakToken) return null;
	for (const token of parentBreakToken.childBreakTokens) {
		if (token.node?.isColumnFlow && token.node !== childNode) {
			const nested = findChildBreakToken(token, childNode, taken);
			if (nested) return nested;
			continue;
		}
		if (token.node !== childNode || taken?.has(token)) continue;
		taken?.add(token);
		return token;
	}
	return null;
}

/** Whether a box goes on with more than absolutely positioned boxes. */
function takesRoom(token) {
	return !token.isAbsolute && (!token.isAtBlockEnd || token.childBreakTokens.some(takesRoom));
}

/**
 * The column spanner that a multicol container's content resumes at. It is
 * below everything before it, the rest of a float included (CSS Multicol §6).
 *
 * @param {BlockBreakToken} breakToken - Token of the multicol container's column flow
 * @returns {LayoutNode|null} The spanner, or null while other content goes on
 */
export function resumedSpanner(breakToken) {
	const waiting = breakToken.childBreakTokens.filter(takesRoom);
	return waiting.length === 1 && waiting[0].node.isColumnSpanner ? waiting[0].node : null;
}

/**
 * Whether a box resuming from `inputBreakToken` already has a fragment.
 * A shell does not count: BlockContainerAlgorithm zeroes the box's block
 * offset when nothing was placed, so a fragment that composed as an empty
 * shell leaves a token with no consumed extent and not at its block-end.
 *
 * @param {BreakToken|null} inputBreakToken
 * @returns {boolean}
 */
export function isContinuation(inputBreakToken) {
	if (!inputBreakToken || inputBreakToken.isBreakBefore) return false;
	if (inputBreakToken.type === BREAK_TOKEN_INLINE) return inputBreakToken.textOffset > 0;
	return inputBreakToken.consumedBlockSize > 0 || inputBreakToken.isAtBlockEnd;
}

/** Whether every in-flow branch of a token stops at a forced break. */
export function hasOnlyForcedInFlowBreaks(token) {
	if (!token?.continuesInFlow) return false;
	if (token.isForcedBreak) return true;
	// A row's items are as tall as the row, so one without content left only
	// goes on because another does.
	const children = token.childBreakTokens?.filter((child) =>
		child.continuesInFlow && !(child.hasSeenAllChildren && child.childBreakTokens.length === 0)) || [];
	return children.length > 0 && children.every(hasOnlyForcedInFlowBreaks);
}

/**
 * Check if a CSS break-before/break-after value is a forced break.
 * Values like "page", "column", "always", "left", "right" force a
 * break; "auto" and the "avoid"/"avoid-*" family do not.
 *
 * @param {string|null} value - CSS break value
 * @returns {boolean} Whether the value forces a break
 */
export function isForcedBreakValue(value) {
	if (!value || value === "auto") return false;
	if (
		value === "avoid" ||
		value === "avoid-page" ||
		value === "avoid-column" ||
		value === "avoid-region"
	) {
		return false;
	}
	return true;
}

/**
 * Check if a CSS break-before/after/inside value is an avoid value
 * applicable to the current fragmentation context. `avoid` applies to
 * any context; `avoid-page`, `avoid-column`, `avoid-region` apply only
 * to their respective contexts.
 *
 * @param {string|null} value - CSS break value
 * @param {string} [blockFragmentationType] - Active fragmentation context
 * @returns {boolean} Whether the value avoids a break in this context
 */
export function isAvoidBreakValue(value, blockFragmentationType = "page") {
	if (value === "avoid") return true;
	if (blockFragmentationType === "page" && value === "avoid-page") return true;
	if (blockFragmentationType === "column" && value === "avoid-column") return true;
	if (blockFragmentationType === "region" && value === "avoid-region") return true;
	return false;
}

/**
 * Whether a box has yet to place its first formatted line, or the box it would
 * be in. Floats and absolutely positioned boxes can come before it.
 *
 * @param {BreakToken} breakToken - The token the box resumes from
 * @returns {boolean}
 */
function precedesFirstLine(breakToken) {
	if (!isContinuation(breakToken)) return true;
	const first = breakToken.node.children.find((child) => !child.isOutOfFlow);
	const token = first && findChildBreakToken(breakToken, first);
	return !!token && precedesFirstLine(token);
}

/**
 * The value of the attribute that marks the rest of a split box, by which the
 * override rules tell whether the box's `::first-line` is still to come.
 *
 * @param {BreakToken} breakToken - The token the box resumes from
 * @returns {""|"before-first-line"}
 */
export function splitValue(breakToken) {
	return precedesFirstLine(breakToken) ? "before-first-line" : "";
}
