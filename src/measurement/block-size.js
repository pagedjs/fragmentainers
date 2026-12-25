import { measureLines, measurementRange } from "./line-box.js";
import { hasNonCollapsibleText } from "../styles/css-values.js";
import { HORIZONTAL_AXES } from "../layout/flow-axes.js";

/** @import { FlowAxes } from "../layout/flow-axes.js" */

/**
 * Measure the rendered block size of a DOM element's border box.
 *
 * @param {Element} element - Element to measure
 * @param {FlowAxes} [axes] - Axes of the flow the element is laid out in
 * @returns {number} Border-box block size in CSS pixels
 */
export function measureElementBlockSize(element, axes = HORIZONTAL_AXES) {
	return axes.blockSize(element.getBoundingClientRect());
}

/**
 * Measure the rendered inline size of a DOM element's border box.
 *
 * @param {Element} element - Element to measure
 * @param {FlowAxes} [axes] - Axes of the flow the element is laid out in
 * @returns {number} Border-box inline size in CSS pixels
 */
export function measureElementInlineSize(element, axes = HORIZONTAL_AXES) {
	return axes.inlineSize(element.getBoundingClientRect());
}

const BLOCK_DISPLAYS_FOR_INTRINSIC = new Set([
	"block",
	"flex",
	"grid",
	"table",
	"list-item",
	"table-row-group",
	"table-header-group",
	"table-footer-group",
	"table-row",
	"table-caption",
]);

function parsePx(value) {
	const n = parseFloat(value);
	return Number.isFinite(n) ? n : 0;
}

/**
 * Block size of a table cell's in-flow content along the flow, excluding its
 * padding and border: the margin-box span of its block-level children, or its
 * line count times its line height when it has none.
 *
 * @param {Element} element - The cell
 * @param {function(): number} lineHeight - Returns the cell's line height;
 *   called only when the content has fewer than two lines to measure it from
 * @param {object} [options]
 * @param {boolean} [options.inlineOnly=false] - The cell's content is all
 *   inline-level, so no child can be block-level and the per-child style
 *   reads are skipped
 * @param {FlowAxes} [options.axes] - Axes of the flow the cell is laid out in
 * @param {boolean} [options.perpendicular=false] - Whether the cell's own
 *   block axis runs across the flow's block axis
 * @returns {number}
 */
export function measureCellContentBlockSize(
	element,
	lineHeight,
	{ inlineOnly = false, axes = HORIZONTAL_AXES, perpendicular = false } = {},
) {
	const { blockStartSide: start, blockEndSide: end } = axes;
	let spanStart = Infinity;
	let spanEnd = -Infinity;
	let hasBlockChild = false;
	for (const child of inlineOnly && !perpendicular ? [] : element.childNodes) {
		if (child.nodeType === Node.ELEMENT_NODE) {
			const childCs = getComputedStyle(child);
			if (childCs.display === "none") continue;
			// Out-of-flow children don't contribute to the in-flow content span.
			if (childCs.position === "absolute" || childCs.position === "fixed") continue;
			const rect = child.getBoundingClientRect();
			// Margins render inside the cell's BFC, so extend the span to the
			// child's margin box. min-start→max-end reproduces the browser's
			// collapsed sibling-margin layout.
			const marginStart = parsePx(childCs.getPropertyValue(`margin-${start}`));
			const marginEnd = parsePx(childCs.getPropertyValue(`margin-${end}`));
			spanStart = Math.min(spanStart, axes.blockStart(rect) - marginStart);
			spanEnd = Math.max(spanEnd, axes.blockEnd(rect) + marginEnd);
			if (BLOCK_DISPLAYS_FOR_INTRINSIC.has(childCs.display)) hasBlockChild = true;
		} else if (child.nodeType === Node.TEXT_NODE && hasNonCollapsibleText(child.textContent)) {
			// Text outside any block child still contributes to the content span.
			const range = measurementRange();
			range.selectNodeContents(child);
			const rect = range.getBoundingClientRect();
			if (axes.blockSize(rect) > 0) {
				spanStart = Math.min(spanStart, axes.blockStart(rect));
				spanEnd = Math.max(spanEnd, axes.blockEnd(rect));
			}
		}
	}

	// Perpendicular cell: its lines stack across the flow, so its extent
	// along the flow is the content span, not a line count.
	if (hasBlockChild || perpendicular) return spanStart === Infinity ? 0 : spanEnd - spanStart;
	// Only out-of-flow children, whose text has lines that take no space here.
	if (!inlineOnly && spanStart === Infinity) return 0;
	const measured = measureLines(element, axes);
	if (measured.count === 0) return 0;
	return measured.count * ((measured.lineHeight > 0 ? measured.lineHeight : 0) || lineHeight());
}
