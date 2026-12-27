/**
 * Layout helpers — small stateless utilities used across layout algorithms.
 *
 * - isMonolithic / getMonolithicBlockSize: classify nodes that can't be
 *   fragmented (replaced elements, scroll containers, fixed-height
 *   overflow:hidden) and get their size without a full layout pass.
 *
 * - buildCumulativeHeights / estimateBreakPoints: prefix-sum based
 *   speculative break estimation. After block sizes are cached, these
 *   compute cumulative heights and estimate fragmentainer break points
 *   in O(log N) per query. The estimates are approximate: they account
 *   for collapsed sibling margins but not forced breaks, named page
 *   changes, or break-inside/before/after rules. Block layout accumulates
 *   the same advances as it visits each child.
 */

import { hasNonCollapsibleText } from "../styles/css-values.js";
import { collapseMargins } from "./margin-collapsing.js";

/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { BlockBreakToken } from "../fragmentation/tokens.js" */
/** @import { LayoutNode } from "./layout-node-base.js" */
/** @import { DOMLayoutNode } from "./layout-node.js" */

export const MIN_CHILDREN_FOR_ESTIMATE = 20;

const REPLACED_ELEMENTS = new Set(["img", "video", "canvas", "iframe", "embed", "object", "svg"]);

/**
 * Whether layout treats the element as a replaced box.
 * @param {Element} element
 * @returns {boolean}
 */
export function isReplacedElement(element) {
	return REPLACED_ELEMENTS.has(element.tagName?.toLowerCase());
}

const BOXLESS_ELEMENTS = new Set(["style", "link", "script", "template"]);

/**
 * Whether an open shadow tree holds anything besides unnamed slots for the
 * element's content. Composition clones a shadow tree whole, so such an
 * element cannot be divided.
 *
 * @param {Element} element
 * @returns {boolean}
 */
export function hasShadowBoxes({ shadowRoot }) {
	return Array.from(shadowRoot?.childNodes ?? []).some((node) => {
		if (node.nodeType === Node.TEXT_NODE) return hasNonCollapsibleText(node.data);
		if (node.nodeType !== Node.ELEMENT_NODE || BOXLESS_ELEMENTS.has(node.localName)) return false;
		return node.localName !== "slot" || node.name !== "";
	});
}

/**
 * Replaced elements, math roots, whole shadow hosts, scroll containers and
 * `overflow: hidden` boxes with an explicit block size, and boxes whose block
 * flow direction differs from their parent's have no internal break points.
 * @param {LayoutNode} node
 * @returns {boolean}
 */
export function isMonolithic(node) {
	return (
		node.isReplacedElement ||
		node.isMathRoot ||
		node.hasShadowBoxes ||
		// CSS Writing Modes 4 §7.3.4: an orthogonal flow's lines each span its
		// whole extent in the parent's flow, leaving no break between them. A
		// reversed block flow is not orthogonal but is monolithic by design.
		node.hasOrthogonalFlow ||
		((node.isScrollable || node.hasOverflowHidden) && node.hasExplicitBlockSize)
	);
}

/**
 * Whether a box that continues on another fragmentainer is still measured
 * with all of its content. Every row sizes a table's columns, and a monolithic
 * box's token has seen all children while part of the box is still to come.
 * @param {LayoutNode} node
 * @returns {boolean}
 */
export function isMeasuredWhole(node) {
	return node.isTable || isMonolithic(node);
}

/**
 * Whether all that a box carries on to the next fragmentainer is overflow it
 * clips. A child that a handler moved is placed outside the box, and one that
 * is absolutely positioned can have its containing block outside.
 * @param {BlockBreakToken} token
 * @returns {boolean}
 */
export function isClippedAway(token) {
	const { node, isAtBlockEnd } = token;
	if (!isAtBlockEnd || !node.clipsBlockOverflow) return false;
	const canEscape = (child) =>
		child.isDeferred ||
		(node.position === "static" && child.node.position === "absolute") ||
		child.childBreakTokens?.some(canEscape);
	return !token.childBreakTokens.some(canEscape);
}

/**
 * Get the block size of a monolithic element without full layout.
 * @param {LayoutNode} node
 * @param {ConstraintSpace} constraintSpace
 * @returns {number}
 */
export function getMonolithicBlockSize(node, constraintSpace) {
	// computedBlockSize is null for auto-height scrollables (overflow scroll/auto
	// with no explicit height); fall back to the browser-measured border-box size
	// so the parent can still decide whether the element fits.
	const computed = node.computedBlockSize(constraintSpace.availableInlineSize);
	return computed != null ? computed : node.blockSize;
}

/**
 * Estimated block advance through one child, including the gap before it.
 *
 * @param {LayoutNode[]} children - Siblings in layout order
 * @param {number} index - Child to measure
 * @param {number} tableSpacing - Block-axis border spacing in px
 * @returns {number} Block advance in px
 */
function childBlockAdvance(children, index, tableSpacing) {
	const child = children[index];
	if (child.isAbsolutelyPositioned) return 0;
	const start = child.marginBlockStart || 0;
	let i = index - 1;
	while (children[i]?.isAbsolutelyPositioned) i--;
	const prev = children[i];
	const margin = prev ? collapseMargins(prev.marginBlockEnd || 0, start) : start;
	const spacing = prev && tableSpacing > 0 ? tableSpacing : 0;
	return margin + spacing + (child.blockSize || 0);
}

/**
 * Build a prefix sum of block sizes for a node's children.
 *
 * Includes the first child's start margin, collapsed margins between
 * siblings and any intervening table border spacing.
 *
 * @param {DOMLayoutNode} node
 * @returns {Float64Array} Length = children.length + 1
 */
export function buildCumulativeHeights(node) {
	const children = node.children;
	const n = children.length;
	const cumulative = new Float64Array(n + 1);
	const tableSpacing = node.borderSpacingBlock;

	for (let i = 0; i < n; i++) {
		cumulative[i + 1] = cumulative[i] + childBlockAdvance(children, i, tableSpacing);
	}

	return cumulative;
}

/**
 * Estimate fragmentainer break points from cumulative heights.
 *
 * Returns an array of child indices where each fragmentainer starts.
 * Uses binary search for O(log N) per break point.
 *
 * @param {Float64Array} cumulative — from buildCumulativeHeights
 * @param {number} fragmentainerBlockSize — page/column height
 * @param {number} [containerBoxStart=0] — padding-top + border-top
 * @param {number} [containerBoxEnd=0] — padding-bottom + border-bottom
 * @returns {number[]} Child indices where each fragmentainer starts
 */
export function estimateBreakPoints(
	cumulative,
	fragmentainerBlockSize,
	containerBoxStart = 0,
	containerBoxEnd = 0,
) {
	const effectiveHeight = fragmentainerBlockSize - containerBoxStart - containerBoxEnd;
	if (effectiveHeight <= 0) return [0];

	const n = cumulative.length - 1; // number of children
	const breaks = [0];
	let pageStart = 0;
	let startOffset = 0;

	while (pageStart < n) {
		const targetHeight = startOffset + effectiveHeight;

		// Binary search: last child index whose cumulative end <= targetHeight
		let lo = pageStart;
		let hi = n;
		while (lo < hi) {
			const mid = (lo + hi + 1) >>> 1;
			if (cumulative[mid] <= targetHeight) {
				lo = mid;
			} else {
				hi = mid - 1;
			}
		}

		if (lo <= pageStart) {
			// Single child exceeds page — advance past it
			lo = pageStart + 1;
		}

		if (lo >= n) break; // all children assigned
		breaks.push(lo);
		startOffset = cumulative[lo];
		pageStart = lo;
	}

	return breaks;
}
