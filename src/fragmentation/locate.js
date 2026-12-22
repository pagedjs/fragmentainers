import {
	INLINE_ATOMIC,
	INLINE_CLOSE_TAG,
	INLINE_OPEN_TAG,
	INLINE_TEXT,
} from "../measurement/collect-inlines.js";
import { rendersNothing } from "./fragment.js";
import { emptyInlineIsWithin } from "./inline-break.js";
import { BREAK_TOKEN_BLOCK, BREAK_TOKEN_INLINE, findChildBreakToken } from "./tokens.js";

function contains(ancestor, descendant) {
	return (
		ancestor !== descendant &&
		typeof ancestor?.contains === "function" &&
		ancestor.contains(descendant)
	);
}

// A fragment's descendants come from its element's subtree, so one whose
// element is neither the target, inside it, nor around it holds no match.
function isUnrelated(element, target) {
	return (
		typeof element?.contains === "function" &&
		!element.contains(target) &&
		!target.contains(element)
	);
}

function isContinuation(token) {
	return token !== null && !token.isBreakBefore;
}

function childInputToken(parentToken, childNode, taken) {
	if (!Array.isArray(parentToken?.childBreakTokens)) return null;
	return findChildBreakToken(parentToken, childNode, taken);
}

function mergeMatches(matches) {
	const found = matches.filter((match) => match.found);
	if (found.length === 0) return { found: false, precise: false, continuation: false };

	const precise = found.filter((match) => match.precise);
	const relevant = precise.length > 0 ? precise : found;
	return {
		found: true,
		precise: precise.length > 0,
		// One fresh occurrence makes the source target fresh on this fragmentainer.
		continuation: relevant.every((match) => match.continuation),
	};
}

function includeRange(range, start, end) {
	if (!Number.isFinite(start) || !Number.isFinite(end)) return;
	range.start = Math.min(range.start, start);
	range.end = Math.max(range.end, end);
}

/**
 * The flat text range an element occupies in InlineItemsData.
 *
 * @param {Object[]} items - InlineItemsData.items array
 * @param {Element} target
 * @returns {{ start: number, end: number, emptyInlines: number[] }|null}
 *   `emptyInlines`: item indexes of the empty inlines in the element, itself
 *   included, which no offset places. Null when the element has no item.
 */
function inlineTargetRange(items, target) {
	const range = { start: Infinity, end: -Infinity, emptyInlines: [] };
	const openRanges = new Map();

	for (let index = 0; index < items.length; index++) {
		const item = items[index];
		if (item.type === INLINE_OPEN_TAG) {
			openRanges.set(item.element, [item.startOffset, item.endOffset]);
			if (item.element === target || contains(target, item.element)) {
				includeRange(range, item.startOffset, item.endOffset);
				if (item.startOffset === item.endOffset) range.emptyInlines.push(index);
			}
		} else if (item.type === INLINE_CLOSE_TAG) {
			if (item.element === target || contains(target, item.element)) {
				const offsets = openRanges.get(item.element);
				if (offsets) includeRange(range, offsets[0], offsets[1]);
			}
		} else if (item.type === INLINE_ATOMIC) {
			if (
				item.element === target ||
				contains(target, item.element) ||
				contains(item.element, target)
			) {
				includeRange(range, item.startOffset, item.endOffset);
			}
		} else if (item.type === INLINE_TEXT && contains(target, item.domNode)) {
			includeRange(range, item.startOffset, item.endOffset);
		}
	}

	return Number.isFinite(range.start) && Number.isFinite(range.end) ? range : null;
}

function locateInline(fragment, inputToken, target, ranges) {
	const data = fragment.node.inlineItemsData;
	if (!data?.items?.length) return { found: false, precise: false, continuation: false };

	if (!ranges.has(data)) ranges.set(data, inlineTargetRange(data.items, target));
	const range = ranges.get(data);
	if (!range || range.start > range.end) {
		return { found: false, precise: false, continuation: false };
	}

	const start = inputToken?.type === BREAK_TOKEN_INLINE ? inputToken.textOffset : 0;
	const continues = fragment.breakToken?.type === BREAK_TOKEN_INLINE;
	const end = continues ? fragment.breakToken.textOffset : data.textContent.length;
	// An empty inline occupies no offset: it is in the one fragment whose
	// lines render it, as `Fragment.buildInlineContent()` composes it. An
	// inline that closes around one is composed there too, as a shell.
	const found =
		(range.start < range.end && range.start < end && range.end > start) ||
		range.emptyInlines.some((index) =>
			emptyInlineIsWithin(data.items, data.textContent, index, start, end, continues),
		);
	return {
		found,
		precise: found,
		continuation: found && start > range.start,
	};
}

function locateInFragment(fragment, inputToken, target, ranges) {
	const node = fragment?.node;
	if (!node) return { found: false, precise: false, continuation: false };

	if (node.isInlineNode) return locateInline(fragment, inputToken, target, ranges);

	if (node.element === target) {
		return { found: true, precise: true, continuation: isContinuation(inputToken) };
	}

	const childMatches = [];
	const taken = new Set();
	for (const child of fragment.childFragments ?? []) {
		if (!child.node) continue;
		const childToken = childInputToken(inputToken, child.node, taken);
		if (isUnrelated(child.node.element, target)) continue;
		// A shell left behind by content pushed whole to the next fragmentainer
		// is never composed.
		if (rendersNothing(child, childToken)) continue;
		childMatches.push(locateInFragment(child, childToken, target, ranges));
	}

	const nested = mergeMatches(childMatches);
	if (nested.found) return nested;

	const element = node.element;
	if (element && contains(target, element)) {
		// Box-less ancestors occupy a fragmentainer when one of their source
		// descendants does; exact descendants remain the preferred match above.
		return { found: true, precise: false, continuation: isContinuation(inputToken) };
	}

	// Past its block-end the box is composed as an emptied shell: a cell or
	// item that finished on an earlier fragmentainer renders no descendant here.
	const isPastBlockEnd = inputToken?.type === BREAK_TOKEN_BLOCK && inputToken.isAtBlockEnd;
	const hasNodeChildren =
		fragment.removedChildren?.length > 0 ||
		(fragment.childFragments ?? []).some((child) => child.node);
	if (element && !hasNodeChildren && !isPastBlockEnd && contains(element, target)) {
		// A leaf block is composed with cloneNode(true), so a source descendant
		// with no LayoutNode of its own occupies the same fragment interval.
		return { found: true, precise: false, continuation: isContinuation(inputToken) };
	}

	return { found: false, precise: false, continuation: false };
}

/**
 * Whether a handler placed the element, or one around it, in this
 * fragmentainer. A removed box has no fragment in the main flow.
 *
 * @param {import("./fragment.js").Fragment} fragment
 * @param {Element} target
 * @returns {boolean}
 */
function isPlacedByHandler(fragment, target) {
	for (const { placed } of fragment.handlerPlacements?.values() ?? []) {
		if (placed?.some((element) => element.contains(target))) return true;
	}
	return false;
}

function locateInFragmentainer(fragment, inputToken, target, ranges) {
	const match = locateInFragment(fragment, inputToken, target, ranges);
	if (match.found || !isPlacedByHandler(fragment, target)) return match;
	return { found: true, precise: false, continuation: false };
}

/**
 * Locate a source element in an ordered run of top-level fragments, whether it
 * was laid out in the main flow or placed by a handler.
 *
 * @param {import("./fragment.js").Fragment[]} fragments
 * @param {Element} element
 * @param {object} [options]
 * @param {import("./fragment.js").Fragment|null} [options.previous]
 * @param {number} [options.indexOffset=0]
 * @returns {{ index: number, fragment: import("./fragment.js").Fragment, isContinuation: boolean }[]}
 */
export function locate(fragments, element, { previous = null, indexOffset = 0 } = {}) {
	if (!Array.isArray(fragments) || !element) return [];

	const ranges = new WeakMap();
	let seen = false;
	if (previous && !previous.isBlank) {
		seen = locateInFragmentainer(previous, null, element, ranges).found;
	}

	const locations = [];
	let previousFragment = previous;
	for (let i = 0; i < fragments.length; i++) {
		const fragment = fragments[i];
		const inputToken = previousFragment?.breakToken ?? null;
		if (fragment.isBlank) {
			previousFragment = fragment;
			continue;
		}
		const match = locateInFragmentainer(fragment, inputToken, element, ranges);
		if (match.found) {
			locations.push({
				index: indexOffset + i,
				fragment,
				// The token of a shell that was not composed continues nothing.
				isContinuation: match.precise
					? seen && match.continuation
					: seen || match.continuation,
			});
			seen = true;
		}
		previousFragment = fragment;
	}
	return locations;
}
