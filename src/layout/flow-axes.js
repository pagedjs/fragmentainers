/**
 * Mapping from the logical flow-relative axes of a writing mode onto the
 * physical geometry that DOMRects and physical CSS properties report
 * (CSS Writing Modes 4 §6).
 *
 * @module
 */

/**
 * @typedef {object} FlowAxes
 * @property {"horizontal-tb"|"vertical-rl"|"vertical-lr"|"sideways-rl"|"sideways-lr"} writingMode
 * @property {"tb"|"rl"|"lr"} blockFlow - Block flow direction (CSS Writing
 *   Modes 4 §3.2)
 * @property {"ltr"|"rtl"} direction
 * @property {boolean} isVertical
 * @property {(rect: DOMRectReadOnly) => number} blockStart
 * @property {(rect: DOMRectReadOnly) => number} blockEnd
 * @property {(rect: DOMRectReadOnly) => number} blockSize
 * @property {(rect: DOMRectReadOnly) => number} inlineSize
 * @property {(rect: DOMRectReadOnly) => number} lineLeft - Low end of the
 *   rect's physical range along the inline axis, with `lineRight` the high
 *   end. They are only used to test whether two ranges overlap, so
 *   sideways-lr uses top and bottom even though its line-left is the bottom.
 * @property {(rect: DOMRectReadOnly) => number} lineRight
 * @property {"top"|"right"|"bottom"|"left"} blockStartSide
 * @property {"top"|"right"|"bottom"|"left"} blockEndSide
 * @property {"top"|"right"|"bottom"|"left"} inlineStartSide
 * @property {"top"|"right"|"bottom"|"left"} inlineEndSide
 */

const HORIZONTAL_GEOMETRY = {
	blockFlow: "tb",
	isVertical: false,
	blockStart: (rect) => rect.top,
	blockEnd: (rect) => rect.bottom,
	blockSize: (rect) => rect.height,
	inlineSize: (rect) => rect.width,
	lineLeft: (rect) => rect.left,
	lineRight: (rect) => rect.right,
	blockStartSide: "top",
	blockEndSide: "bottom",
	lineLeftSide: "left",
	lineRightSide: "right",
};

// Block offsets are negated so they increase in flow order, as they do in
// the other modes.
const VERTICAL_RL_GEOMETRY = {
	blockFlow: "rl",
	isVertical: true,
	blockStart: (rect) => -rect.right,
	blockEnd: (rect) => -rect.left,
	blockSize: (rect) => rect.width,
	inlineSize: (rect) => rect.height,
	lineLeft: (rect) => rect.top,
	lineRight: (rect) => rect.bottom,
	blockStartSide: "right",
	blockEndSide: "left",
	lineLeftSide: "top",
	lineRightSide: "bottom",
};

const VERTICAL_LR_GEOMETRY = {
	blockFlow: "lr",
	isVertical: true,
	blockStart: (rect) => rect.left,
	blockEnd: (rect) => rect.right,
	blockSize: (rect) => rect.width,
	inlineSize: (rect) => rect.height,
	lineLeft: (rect) => rect.top,
	lineRight: (rect) => rect.bottom,
	blockStartSide: "left",
	blockEndSide: "right",
	lineLeftSide: "top",
	lineRightSide: "bottom",
};

// CSS Writing Modes 4 §6.4: sideways-lr lines run bottom to top, so its
// line-left is the bottom; its block flow is vertical-lr's.
const SIDEWAYS_LR_GEOMETRY = {
	...VERTICAL_LR_GEOMETRY,
	lineLeftSide: "bottom",
	lineRightSide: "top",
};

const GEOMETRY_BY_MODE = {
	"horizontal-tb": HORIZONTAL_GEOMETRY,
	"vertical-rl": VERTICAL_RL_GEOMETRY,
	"vertical-lr": VERTICAL_LR_GEOMETRY,
	"sideways-rl": VERTICAL_RL_GEOMETRY,
	"sideways-lr": SIDEWAYS_LR_GEOMETRY,
};

const AXES_CACHE = new Map();

/**
 * Flow axes for a writing mode and inline base direction. Results are
 * frozen and shared, so two calls with equivalent arguments return the
 * same object.
 *
 * @param {string} [writingMode] - Computed `writing-mode`. sideways-rl and
 *   sideways-lr use the block geometry of vertical-rl and vertical-lr, and
 *   unknown values are treated as horizontal-tb.
 * @param {string} [direction] - Computed `direction`. Any value other than
 *   `"rtl"` is treated as ltr.
 * @returns {FlowAxes}
 */
export function flowAxes(writingMode = "horizontal-tb", direction = "ltr") {
	const mode = Object.hasOwn(GEOMETRY_BY_MODE, writingMode) ? writingMode : "horizontal-tb";
	const geometry = GEOMETRY_BY_MODE[mode];
	const dir = direction === "rtl" ? "rtl" : "ltr";
	const key = `${mode}|${dir}`;
	let axes = AXES_CACHE.get(key);
	if (!axes) {
		// CSS Writing Modes 4 §6.2: inline-start is line-left under ltr and
		// line-right under rtl.
		const rtl = dir === "rtl";
		axes = Object.freeze({
			writingMode: mode,
			blockFlow: geometry.blockFlow,
			direction: dir,
			isVertical: geometry.isVertical,
			blockStart: geometry.blockStart,
			blockEnd: geometry.blockEnd,
			blockSize: geometry.blockSize,
			inlineSize: geometry.inlineSize,
			lineLeft: geometry.lineLeft,
			lineRight: geometry.lineRight,
			blockStartSide: geometry.blockStartSide,
			blockEndSide: geometry.blockEndSide,
			inlineStartSide: rtl ? geometry.lineRightSide : geometry.lineLeftSide,
			inlineEndSide: rtl ? geometry.lineLeftSide : geometry.lineRightSide,
		});
		AXES_CACHE.set(key, axes);
	}
	return axes;
}

/** Axes of a horizontal-tb, ltr flow: the default wherever none is given. */
export const HORIZONTAL_AXES = flowAxes();
