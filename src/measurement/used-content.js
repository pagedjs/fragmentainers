import { BREAK_TOKEN_INLINE } from "../fragmentation/tokens.js";
import { isList, listItems, listStart, listStep } from "../fragmentation/list-numbers.js";
import { parseCounterDirective } from "../fragmentation/counter-state.js";
import { isMeasuredWhole } from "../layout/layout-helpers.js";

/** @import { BreakToken, InlineBreakToken } from "../fragmentation/tokens.js" */
/** @import { CounterSnapshot } from "../fragmentation/counter-state.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

/**
 * A box a break token resumes.
 *
 * @typedef {object} ResumedBox
 * @property {LayoutNode} node
 * @property {LayoutNode|null} child - The first child it resumes
 * @property {BreakToken} token
 */

/**
 * A measurement-only `margin-block-start` override for a continuing float or
 * an unforced break beside one.
 *
 * @typedef {object} MarginShift
 * @property {LayoutNode} node
 * @property {number} margin - CSS px value
 */

/**
 * What a break token says of the content before it: the boxes it resumes, the
 * children of those that are finished, the text it resumes partway through,
 * and any measurement margin shifts needed when a float crosses the break.
 *
 * A table or a monolithic box keeps all of its content. Grid containers and
 * row flex containers keep their items, which share out the space.
 *
 * @param {BreakToken|null} breakToken
 * @returns {{ boxes: ResumedBox[], finished: Node[], texts: InlineBreakToken[], shifts: MarginShift[], whole: Element|null }}
 *   `whole`: the first box resumed with all of its content
 */
export function usedContent(breakToken) {
	const boxes = [];
	const finished = [];
	const texts = [];
	const shifts = [];
	const collectShifts = hasFloat(breakToken);
	let whole = null;
	const visit = (token) => {
		const { node } = token;
		if (token.isRepeated) return;
		if (
			collectShifts &&
			node.element &&
			!token.isForcedBreak &&
			!(node.isFloating && token.isBreakBefore)
		) {
			const isWhole = node.isFloating && token.childBreakTokens.length === 0;
			shifts.push({ node, margin: isWhole ? -token.consumedBlockSize : 0 });
		}
		if (token.isBreakBefore) return;
		if (token.type === BREAK_TOKEN_INLINE) {
			if (token.textOffset > 0) texts.push(token);
			return;
		}
		const child = token.childBreakTokens[0]?.node ?? null;
		// A box moved whole to the next fragmentainer has yet to start.
		if (token.consumedBlockSize === 0 && !token.isAtBlockEnd) {
			if (collectShifts) token.childBreakTokens.forEach(visit);
			return;
		}
		if (isMeasuredWhole(node)) {
			whole ??= node.element;
			return;
		}
		if (node.element) boxes.push({ node, child, token });
		if (!child) return;
		if (
			(!node.isFlexContainer || node.flexDirection.startsWith("column")) &&
			!node.isGridContainer &&
			!node.isMulticolContainer &&
			!node.isTableRow
		) {
			finished.push(...finishedChildren(token));
		}
		token.childBreakTokens.forEach(visit);
	};
	if (breakToken) visit(breakToken);
	return { boxes, finished, texts, shifts, whole };
}

/**
 * Whether a break splits a float or moves one past it. The text after the
 * break was measured beside that float where it no longer is.
 *
 * @param {BreakToken|null} breakToken
 * @returns {boolean}
 */
export function hasFloat(breakToken) {
	return !!breakToken && (!!breakToken.node.isFloating || (breakToken.childBreakTokens ?? []).some(hasFloat));
}

/**
 * Nodes of the finished children: those without a token that come before the
 * last resumed child, or anywhere once every child has been seen. Parallel
 * flows (CSS Fragmentation §2.1) leave some between and after resumed ones.
 */
function* finishedChildren({ node, childBreakTokens, hasSeenAllChildren }) {
	const { children } = node;
	const resumed = new Set(childBreakTokens.map((token) => token.node));
	const last = children.indexOf(childBreakTokens.at(-1).node);
	for (let i = hasSeenAllChildren ? children.length - 1 : last; i >= 0; i--) {
		const child = children[i];
		// Later pages repeat a fixed box, and find its place in the source.
		if (resumed.has(child) || child.position === "fixed") continue;
		const nodes = child.isInlineNode ? child.childNodes : [child.element];
		for (const entry of nodes) if (entry.isConnected) yield entry;
	}
}

/**
 * The counter values at a break, by the resumed box whose content they apply to.
 *
 * @param {ResumedBox[]} boxes
 * @param {Node[]} finished - The finished content that is taken out
 * @param {CounterSnapshot|null} counters
 * @returns {Map<ResumedBox, { counters: string, listItem: number|null }>} The
 *   `counter-set` value, and the number of the last list item, which Chromium
 *   counts apart from the counters
 */
export function resumedCounters(boxes, finished, counters) {
	const [root] = boxes;
	const entries = new Map();
	const entryOf = (box) => {
		if (!entries.has(box)) entries.set(box, { counters: "", listItem: null });
		return entries.get(box);
	};
	const byElement = new Map(boxes.map((box) => [box.node.element, box]));
	for (const stacks of counters ? [counters.frames, ...counters.suspended.values()] : []) {
		for (const [name, frames] of stacks) {
			for (const { scope, creator, value } of frames) {
				const made = byElement.get(creator);
				const isReset = made && parseCounterDirective(made.node.counterReset).some((entry) => entry.name === name);
				const box = isReset ? made : scope.nodeType ? byElement.get(scope) : root;
				if (box) entryOf(box).counters += ` ${name} ${value}`;
			}
		}
	}
	const removed = new Set(finished);
	const isLeft = ({ element }) => !element || (element.isConnected && !removed.has(element));
	for (const box of boxes) {
		const { node, child, token } = box;
		if (!isList(node)) continue;
		const index = child ? node.children.indexOf(child) : 0;
		const items = [...listItems(node.children.slice(index), token, isLeft)];
		if (items.length === 0 || items.length === [...listItems(node.children)].length) continue;
		entryOf(box).listItem = listStart(node, items) - listStep(node);
	}
	return entries;
}

/**
 * Take a node out of the document.
 *
 * @param {Node} node
 * @returns {() => void} Puts it back
 */
export function removeNode(node) {
	const { parentNode, nextSibling } = node;
	node.remove();
	return () => parentNode.insertBefore(node, nextSibling);
}
