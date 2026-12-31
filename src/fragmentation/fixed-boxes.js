import { FRAGMENTATION_PAGE } from "./constraint-space.js";
import { flowAxes } from "../layout/flow-axes.js";
import { collapseMargins } from "../layout/margin-collapsing.js";

/** @import { ConstraintSpace } from "./constraint-space.js" */
/** @import { Fragment } from "./fragment.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */
/** @import { Measurer } from "../measurement/measurer.js" */

/**
 * A `position: fixed` box that a page repeats, and where it would be on that
 * page if it were static, in CSS pixels from the page's content edges.
 *
 * @typedef {object} FixedBox
 * @property {Element} source
 * @property {number} blockStart - Infinity on pages before the box is reached
 * @property {number} inlineStart
 * @property {number} inlineEnd
 * @property {string} direction - Computed `direction` of the box's parent
 * @property {boolean} isMeasured - Whether layout came to the box, so that later pages keep its position
 */

/** @typedef {{ container: LayoutNode, node: LayoutNode, constraintSpace: ConstraintSpace }} LeftOutBox */

const FIELDS = ["source", "blockStart", "inlineStart", "inlineEnd", "direction", "isMeasured"];

/**
 * @param {readonly FixedBox[]|null} left
 * @param {readonly FixedBox[]|null} right
 * @returns {boolean}
 */
export function fixedBoxesEqual(left, right) {
	if (left === null || right === null) return left === right;
	return (
		left.length === right.length &&
		left.every((box, i) => FIELDS.every((field) => box[field] === right[i][field]))
	);
}

/**
 * The fixed boxes a page's layout left out, by element.
 *
 * @param {Fragment} fragment
 * @param {Map<Element, LeftOutBox>} [boxes]
 * @returns {Map<Element, LeftOutBox>}
 */
function leftOutBoxes(fragment, boxes = new Map()) {
	for (const { node, constraintSpace } of fragment.removedChildren) {
		if (node.position === "fixed") boxes.set(node.element, { container: fragment.node, node, constraintSpace });
	}
	for (const child of fragment.childFragments) leftOutBoxes(child, boxes);
	return boxes;
}

/**
 * The block-end margin of the content a fixed box follows, which its own
 * block-start margin was collapsed with.
 *
 * @param {LayoutNode} container
 * @param {LayoutNode} node
 * @returns {number|null} Null when the box follows no content
 */
function precedingMargin(container, node) {
	// Flex items' margins do not collapse (CSS Flexbox §3).
	if (container.display?.endsWith("flex")) return 0;
	const children = container.children;
	const previous = children.slice(0, children.indexOf(node)).findLast((child) => !child.isOutOfFlow);
	if (!previous) return null;
	return collapseMargins(previous.marginBlockEnd || 0, previous.collapsedMarginBlockEnd || 0);
}

/**
 * The recorded offset is below the box's own margin, which the composed copy
 * applies again.
 *
 * @param {LeftOutBox} box
 * @param {number} bodyMargin - Body margin above the first child of the root
 * @returns {number}
 */
function staticBlockStart({ container, node, constraintSpace }, bodyMargin) {
	const offset = constraintSpace.blockOffsetInFragmentainer;
	const margin = node.marginBlockStart || 0;
	if (margin === 0) return offset;
	const preceding = precedingMargin(container, node) ?? bodyMargin;
	return offset - collapseMargins(preceding, margin) + preceding;
}

/**
 * @param {LeftOutBox} box
 * @param {Element} contentRoot
 * @returns {{ inlineStart: number, inlineEnd: number, direction: string }}
 */
function staticInlineEdges({ container, node }, contentRoot) {
	const parent = node.element.parentElement;
	const { writingMode, direction: flowDirection } = container.context.axes;
	const { direction } = getComputedStyle(parent);
	const page = contentRoot.getBoundingClientRect();
	const box = parent.getBoundingClientRect();
	const { inlineStartSide, inlineEndSide } = flowAxes(writingMode, direction);
	const start = Math.abs(box[inlineStartSide] - page[inlineStartSide]) + container.edges.inlineStart;
	const end = Math.abs(box[inlineEndSide] - page[inlineEndSide]) + container.edges.inlineEnd;
	return direction === flowDirection
		? { inlineStart: start, inlineEnd: end, direction }
		: { inlineStart: end, inlineEnd: start, direction };
}

/**
 * Work out where a page shows each fixed box.
 *
 * CSS Positioned Layout 3 §2 / CSS 2.1 §9.6.1: fixed boxes repeat on every
 * page. Insets resolve against the page, and a box whose insets are auto takes
 * its static position (CSS2 §10.6.4) from the page it is first reached on.
 *
 * @param {Fragment} fragment - The page's settled root fragment
 * @param {object} page
 * @param {ConstraintSpace} page.constraintSpace
 * @param {Measurer} page.measurer
 * @param {readonly FixedBox[]|null} page.previous - The boxes of the page before
 * @returns {FixedBox[]|null}
 */
export function placeFixedBoxes(fragment, { constraintSpace, measurer, previous }) {
	const root = fragment.node;
	const { sourceOrder, axes } = root.context;
	// A layout tree made by the caller has no source, and is not composed.
	if (!sourceOrder) return null;
	const leftOut = leftOutBoxes(fragment);
	const known = new Map(previous?.filter((box) => box.isMeasured).map((box) => [box.source, box]));
	// Null for a box that an edit took out of the source, and -1 for one that a
	// handler added before all of it.
	const position = (source) => sourceOrder.position(source) ?? (root.element.contains(source) ? -1 : null);
	const sources = [...new Set([...measurer.fixedElements, ...leftOut.keys(), ...known.keys()])]
		.filter((source) => position(source) !== null)
		.sort((a, b) => position(a) - position(b))
		.filter((source, i, sorted) => !sorted.slice(0, i).some((outer) => outer.contains(source)));
	if (sources.length === 0) return null;
	let boundary;
	return sources.map((source) => {
		const box = known.get(source);
		// A box after content that filled a page is at the top of the next one.
		if (box) return box.blockStart === Infinity ? { ...box, blockStart: 0 } : box;
		boundary ??= sourceOrder.boundary(fragment.breakToken);
		// A top-level box is measured with every segment, so layout can come
		// to it before its place in the source.
		const isReached = position(source) === -1 || !boundary?.isAtOrAfter(source);
		const reached = isReached ? leftOut.get(source) : null;
		// Offsets inside a column or an unfragmented box are not page offsets.
		if (reached?.constraintSpace.blockFragmentationType !== FRAGMENTATION_PAGE) {
			return {
				source, blockStart: isReached ? 0 : Infinity,
				inlineStart: 0, inlineEnd: 0, direction: axes.direction, isMeasured: Boolean(reached),
			};
		}
		const bodyMargin = reached.container === root ? constraintSpace.bodyMarginBlockStart || 0 : 0;
		const blockStart = staticBlockStart(reached, bodyMargin);
		return {
			source,
			blockStart: blockStart >= reached.constraintSpace.fragmentainerBlockSize ? Infinity : blockStart,
			...staticInlineEdges(reached, measurer.contentRoot),
			isMeasured: true,
		};
	});
}

/**
 * Add a copy of each fixed box to a composed page.
 *
 * @param {Element} page
 * @param {Fragment} fragment
 * @returns {void}
 */
export function composeFixedBoxes(page, { fixedBoxes, node, isFirst, bodyMarginOffset }) {
	const { cloneMap } = node.context;
	page.style.setProperty("position", "relative");
	// A fixed box inside inline or monolithic content was cloned with it.
	const sources = new Set(fixedBoxes.map(({ source }) => source));
	const isNested = ({ source: { parentElement } }) => parentElement && parentElement !== node.element;
	for (const el of fixedBoxes.some(isNested) ? page.querySelectorAll("*") : []) {
		if (sources.has(cloneMap.get(el))) el.remove();
	}
	// The body margin the page element carries is part of the layout offsets.
	const bodyMargin = isFirst ? bodyMarginOffset ?? 0 : 0;
	for (const { source, blockStart, inlineStart, inlineEnd, direction } of fixedBoxes) {
		// Page-sized, so that the copy's insets resolve against the page.
		const frame = document.createElement("div");
		frame.dataset.fixedFrame = "";
		frame.style.setProperty("position", "absolute");
		frame.style.setProperty("inset", "0");
		const container = document.createElement("div");
		container.style.setProperty("block-size", "100%");
		container.style.setProperty("margin-inline", `${inlineStart}px ${inlineEnd}px`);
		container.style.setProperty("direction", direction);
		// The page clips what lies past its end. The spacer is longer than the
		// page so that a negative margin on the copy cannot pull it back in.
		const spacer = document.createElement("div");
		spacer.style.setProperty(
			"block-size",
			blockStart === Infinity ? "200%" : `${blockStart - bodyMargin}px`,
		);
		const clone = source.cloneNode(true);
		cloneMap.trackDeep(clone, source);
		clone.dataset.fixedCopy = "";
		clone.style.setProperty("position", "absolute");
		container.append(spacer, clone);
		frame.append(container);
		page.append(frame);
	}
}
