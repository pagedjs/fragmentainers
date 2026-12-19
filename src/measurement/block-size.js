import { measureLines, getLineHeight, measurementRange } from "./line-box.js";
import { computedStyleMap } from "../styles/computed-style-map.js";
import { hasNonCollapsibleText, typedLengthToPx } from "../styles/css-values.js";

/**
 * Measure the rendered block size (height) of a DOM element.
 *
 * @param {Element} element - Element to measure
 * @returns {number} Border-box height in CSS pixels
 */
export function measureElementBlockSize(element) {
	return element.getBoundingClientRect().height;
}

/**
 * Measure the rendered inline size (width) of a DOM element's border box.
 *
 * @param {Element} element - Element to measure
 * @returns {number} Border-box width in CSS pixels
 */
export function measureElementInlineSize(element) {
	return element.getBoundingClientRect().width;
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
 * Measure a table cell's intrinsic content height, independent of any
 * row-stretching the browser applies. `getBoundingClientRect().height`
 * on a `<td>`/`<th>` returns the stretched row height — this helper
 * measures the cell's actual content instead.
 *
 * @param {Element} element
 * @returns {number}
 */
export function measureCellIntrinsicBlockSize(element) {
	const cs = getComputedStyle(element);
	const insetStart = parsePx(cs.paddingTop) + parsePx(cs.borderTopWidth);
	const insetEnd = parsePx(cs.paddingBottom) + parsePx(cs.borderBottomWidth);
	const insets = insetStart + insetEnd;
	const contentHeight = measureCellContentBlockSize(element, () => getLineHeight(element));

	// getComputedStyle returns the USED height for table cells (row-stretched).
	// computedStyleMap returns the computed value — distinguishes explicit
	// lengths from `auto`, so it's safe to use for detecting authored height.
	const styleMap = computedStyleMap(element);
	const explicit = typedLengthToPx(styleMap.get("height")) ?? 0;
	const minHeight = parsePx(cs.minHeight);
	return Math.max(contentHeight + insets, explicit, minHeight);
}

/**
 * Height of a table cell's in-flow content, excluding its padding and
 * border: the margin-box span of its block-level children, or its line
 * count times its line height when it has none.
 *
 * @param {Element} element - The cell
 * @param {function(): number} lineHeight - Returns the cell's line height;
 *   called only when the content has fewer than two lines to measure it from
 * @param {boolean} [inlineOnly=false] - The cell's content is all
 *   inline-level, so no child can be block-level and the per-child style
 *   reads are skipped
 * @returns {number}
 */
export function measureCellContentBlockSize(element, lineHeight, inlineOnly = false) {
	let spanTop = Infinity;
	let spanBottom = -Infinity;
	let hasBlockChild = false;
	for (const child of inlineOnly ? [] : element.childNodes) {
		if (child.nodeType === Node.ELEMENT_NODE) {
			const childCs = getComputedStyle(child);
			if (childCs.display === "none") continue;
			// Out-of-flow children don't contribute to the in-flow content span.
			if (childCs.position === "absolute" || childCs.position === "fixed") continue;
			const rect = child.getBoundingClientRect();
			// Margins render inside the cell's BFC, so extend the span to the
			// child's margin box. min-top→max-bottom reproduces the browser's
			// collapsed sibling-margin layout.
			spanTop = Math.min(spanTop, rect.top - parsePx(childCs.marginTop));
			spanBottom = Math.max(spanBottom, rect.bottom + parsePx(childCs.marginBottom));
			if (BLOCK_DISPLAYS_FOR_INTRINSIC.has(childCs.display)) hasBlockChild = true;
		} else if (child.nodeType === Node.TEXT_NODE && hasNonCollapsibleText(child.textContent)) {
			// Text outside any block child still contributes to the content span.
			const range = measurementRange();
			range.selectNodeContents(child);
			const rect = range.getBoundingClientRect();
			if (rect.height > 0) {
				spanTop = Math.min(spanTop, rect.top);
				spanBottom = Math.max(spanBottom, rect.bottom);
			}
		}
	}

	if (hasBlockChild) return spanTop === Infinity ? 0 : spanBottom - spanTop;
	const measured = measureLines(element);
	if (measured.count === 0) return 0;
	return measured.count * ((measured.lineHeight > 0 ? measured.lineHeight : 0) || lineHeight());
}
