import { BREAK_TOKEN_INLINE } from "../fragmentation/tokens.js";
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
 */

/**
 * What a break token says of the content before it: the boxes it resumes, the
 * children of those that are finished, and the text it resumes partway through.
 *
 * A table or a monolithic box keeps all of its content. Flex and grid
 * containers keep their items, which share out the space.
 *
 * @param {BreakToken|null} breakToken
 * @returns {{ boxes: ResumedBox[], finished: Node[], texts: InlineBreakToken[], whole: Element|null }}
 *   `whole`: the first box resumed with all of its content
 */
export function usedContent(breakToken) {
	const boxes = [];
	const finished = [];
	const texts = [];
	let whole = null;
	const visit = (token) => {
		const { node } = token;
		if (token.isRepeated || token.isBreakBefore) return;
		if (token.type === BREAK_TOKEN_INLINE) {
			if (token.textOffset > 0) texts.push(token);
			return;
		}
		const child = token.childBreakTokens[0]?.node ?? null;
		// A box moved whole to the next fragmentainer has yet to start.
		if (token.consumedBlockSize === 0 && !token.isAtBlockEnd) return;
		if (isMeasuredWhole(node)) {
			whole ??= node.element;
			return;
		}
		if (node.element) boxes.push({ node, child });
		if (!child) return;
		if (
			!node.isFlexContainer &&
			!node.isGridContainer &&
			!node.isMulticolContainer &&
			!node.isTableRow
		) {
			finished.push(...finishedChildren(token));
		}
		token.childBreakTokens.forEach(visit);
	};
	if (breakToken) visit(breakToken);
	return { boxes, finished, texts, whole };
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
	const first = children.indexOf(childBreakTokens[0].node);
	for (let i = hasSeenAllChildren ? children.length - 1 : last; i >= 0; i--) {
		const child = children[i];
		if (resumed.has(child)) continue;
		const nodes = child.isInlineNode ? child.childNodes : [child.element];
		// Everything before a child removed earlier has gone too.
		if (i < first && !nodes.at(-1).isConnected) return;
		for (const entry of nodes) if (entry.isConnected) yield entry;
	}
}

/**
 * The counter values at a break, by the resumed box whose content they apply to.
 *
 * @param {ResumedBox[]} boxes
 * @param {CounterSnapshot|null} counters
 * @returns {Map<ResumedBox, { counters: string, listItem: number }>} The
 *   `counter-set` value, and the number of the last list item, which Chromium
 *   counts apart from the counters
 */
export function resumedCounters(boxes, counters) {
	const [root] = boxes;
	const entries = new Map();
	const entryOf = (box) => {
		if (!entries.has(box)) entries.set(box, { counters: "", listItem: 0 });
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
	for (const box of boxes) {
		const { node, child } = box;
		const index = child ? node.children.indexOf(child) : 0;
		const items = node.children.slice(0, index).filter((sibling) => sibling.element?.localName === "li").length;
		if (items > 0) entryOf(box).listItem = (node.element.start ?? 1) - 1 + items;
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
