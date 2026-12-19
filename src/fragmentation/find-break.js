import { findChildBreakToken } from "./tokens.js";

/** @import { Fragment } from "./fragment.js" */
/** @import { BreakToken } from "./tokens.js" */

/**
 * Lines of an inline fragment that may stay before the anchor's line.
 * CSS Fragmentation §4.4 Rule 3: moving the anchor line must leave at least
 * `widows` lines after the break and `orphans` before it; otherwise none stay.
 *
 * @param {Fragment} fragment - An inline formatting context fragment.
 * @param {BreakToken|null} breakToken - Its incoming inline token.
 * @param {{ startOffset: number }} item - The anchor's inline item.
 * @returns {number} Block extent of the lines that stay, in CSS pixels.
 */
function extentBeforeLine(fragment, breakToken, item) {
	const node = fragment.node;
	const items = node.inlineItemsData.items;
	const measured = node.measureLines();
	const starts = measured.blockStarts.map((_, index) =>
		index === 0 ? 0 : node.measurer.offsetAtLine(items, measured.blockStarts, index),
	);
	const lineAt = (offset) =>
		Math.max(0, starts.findLastIndex((start) => start != null && start <= offset));

	const first = lineAt(breakToken?.textOffset ?? 0);
	let keep = lineAt(item.startOffset) - first;
	keep = Math.min(keep, measured.count - first - (node.widows || 2));
	if (keep < (node.orphans || 2)) keep = 0;

	let extent = 0;
	for (const line of fragment.childFragments.slice(0, keep)) extent += line.blockSize;
	return extent;
}

/**
 * Find the main-flow extent that ends before an anchor, so a fragmentainer
 * retried at that extent moves the anchor to the next one. Used by parallel
 * flows, such as footnotes, whose body did not fit beside its call.
 *
 * `"line"` ends before the anchor's line, respecting the paragraph's widows
 * and orphans. `"block"` ends before the block containing the anchor.
 * Measures the live measurement DOM, so call it during layout.
 *
 * @param {object} input
 * @param {Fragment} input.fragment - The main-flow attempt.
 * @param {Element} input.anchor - An inline element in the main flow.
 * @param {BreakToken|null} input.breakToken - The attempt's incoming token.
 * @param {"line"|"block"} input.boundary
 * @returns {number|null} A positive extent in CSS pixels, zero when no
 *   earlier break can progress, or null when the anchor is not in an inline
 *   formatting context of the fragment.
 * @throws {TypeError} for an unknown boundary
 */
export function findBreakBefore({ fragment, anchor, breakToken, boundary }) {
	if (boundary !== "line" && boundary !== "block") {
		throw new TypeError(`Unknown break boundary: ${String(boundary)}`);
	}

	// `blockStart` is the offset of the nearest ancestor fragment with an
	// element: the block an inline formatting context's anonymous box fills.
	const visit = (current, token, offset, blockStart) => {
		const node = current.node;
		if (node?.isInlineNode) {
			const item = node.inlineItemsData?.items.find(
				(entry) => entry.element === anchor || entry.domNode === anchor,
			);
			if (!item) return null;
			if (boundary === "block") return blockStart;
			return offset + extentBeforeLine(current, token, item);
		}
		for (const child of current.childFragments) {
			if (!child.node) continue;
			const found = visit(
				child,
				findChildBreakToken(token, child.node),
				offset + child.blockOffset,
				node?.element ? offset : blockStart,
			);
			if (found != null) return found;
		}
		return null;
	};
	return visit(fragment, breakToken, 0, 0);
}
