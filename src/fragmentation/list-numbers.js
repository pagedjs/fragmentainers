import { findChildBreakToken, isContinuation } from "./tokens.js";

/** @import { BreakToken } from "./tokens.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

/**
 * A list item in one fragment of its list.
 *
 * @typedef {object} ListItem
 * @property {LayoutNode} node
 * @property {boolean} isResumed - Whether its marker is on an earlier fragment
 */

/**
 * Whether a box has a list number (HTML §4.4.8). An `li` with another display
 * type has none.
 *
 * @param {LayoutNode} node
 * @returns {boolean}
 */
export function isListItem(node) {
	return node.element?.localName === "li" && node.display.endsWith("list-item");
}

/**
 * Whether a box numbers the items in it, at any depth, on its own.
 *
 * @param {LayoutNode} node
 * @returns {boolean}
 */
export function isList(node) {
	return !!node.element?.matches("ol, ul, menu");
}

/**
 * The items of a list among `nodes` and in the boxes that wrap them.
 *
 * @param {LayoutNode[]} nodes
 * @param {BreakToken|null} [breakToken] - The token the parent of `nodes` resumes from
 * @param {(node: LayoutNode) => boolean} [isIncluded] - Leaves boxes out with their items
 * @returns {Generator<ListItem>}
 */
export function* listItems(nodes, breakToken = null, isIncluded = () => true) {
	for (const node of nodes) {
		if (!isIncluded(node)) continue;
		const token = findChildBreakToken(breakToken, node);
		if (isListItem(node)) yield { node, isResumed: isContinuation(token) };
		else if (!isList(node)) yield* listItems(node.children, token, isIncluded);
	}
}

/**
 * The step between the numbers of a list's items.
 *
 * @param {LayoutNode} list
 * @returns {1|-1}
 */
export function listStep(list) {
	return list.element.reversed ? -1 : 1;
}

/**
 * The number that the items of one fragment of a list count from. Items that
 * finished earlier can be missing between resumed ones, which hide their
 * markers, so the first item that shows its marker sets the count.
 *
 * @param {LayoutNode} list
 * @param {ListItem[]} items - The items in the fragment, in document order
 * @returns {number}
 */
export function listStart(list, items) {
	const shown = items.findIndex(({ isResumed }) => !isResumed);
	const index = shown === -1 ? items.length - 1 : shown;
	return itemNumber(list, items[index].node) - index * listStep(list);
}

function itemNumber(list, item) {
	const step = listStep(list);
	// HTML §4.4.5: a reversed list without a start counts down to one.
	const isCountedDown = step === -1 && !list.element.hasAttribute("start");
	let number = (isCountedDown ? [...listItems(list.children)].length : list.element.start ?? 1) - step;
	for (const { node } of listItems(list.children)) {
		const value = parseInt(node.element.getAttribute("value"), 10);
		number = Number.isNaN(value) ? number + step : value;
		if (node === item) break;
	}
	return number;
}
