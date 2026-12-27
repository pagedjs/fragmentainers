import { LayoutHandler, REMOVED } from "./handler.js";
import { clearPersistent, PERSISTENT_ATTR } from "../markers.js";
import { cloneElement } from "../fragmentation/clone-element.js";
import { FRAGMENTATION_PAGE } from "../fragmentation/constraint-space.js";
import { flowAxes } from "../layout/flow-axes.js";
import { collapseMargins } from "../layout/margin-collapsing.js";
import { compareSpecificity, selectorSpecificity, splitSelectorList } from "../styles/selector-utils.js";
import { wrappersActive } from "../styles/walk-rules.js";
import { STYLE_ATTRIBUTE, cascadedValue, layerOf } from "../styles/css-wide-keywords.js";

const MARKER_OWNER = "fixed-position";

// A position value that can compute to fixed: the keyword itself, a
// substitution, or a CSS-wide keyword that inherits or rolls back.
const MAY_BE_FIXED = /\bposition\s*:[^;}]*(fixed|var\(|inherit|unset|revert)/i;
// Content that can make an element fixed without a processed rule.
const INLINE_CANDIDATES = "[style*=fixed i], [style*=\"var(\" i], style, link";

/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

/**
 * Where a fixed box would be if it were static, in CSS pixels from the page's
 * content edges.
 *
 * @typedef {object} StaticPosition
 * @property {Element} source
 * @property {number} blockStart - Infinity on pages before the box is reached
 * @property {number} inlineStart
 * @property {number} inlineEnd
 * @property {string} direction - Computed `direction` of the box's parent
 * @property {boolean} isNested - Whether the box is inside other flow content
 */

const POSITION_FIELDS = ["source", "blockStart", "inlineStart", "inlineEnd", "direction", "isNested"];

/**
 * @param {readonly StaticPosition[]} left
 * @param {readonly StaticPosition[]} right
 * @returns {boolean}
 */
function positionsEqual(left, right) {
	return (
		left.length === right.length &&
		left.every((position, i) => POSITION_FIELDS.every((field) => position[field] === right[i][field]))
	);
}

/**
 * The block-end margin of the content a fixed box follows, which its own
 * block-start margin was collapsed with.
 *
 * @param {LayoutNode} container
 * @param {LayoutNode} child
 * @returns {number|null} Null when the box follows no content
 */
function precedingMargin(container, child) {
	// Flex items' margins do not collapse (CSS Flexbox §3).
	if (container.display?.endsWith("flex")) return 0;
	const children = container.children;
	const previous = children.slice(0, children.indexOf(child)).findLast((node) => !node.isOutOfFlow);
	if (!previous) return null;
	return collapseMargins(previous.marginBlockEnd || 0, previous.collapsedMarginBlockEnd || 0);
}

/**
 * Layout handler for `position: fixed` elements in paged media.
 *
 * CSS Positioned Layout 3 §2 / CSS 2.1 §9.6.1: fixed boxes are out of flow,
 * reserve no space, and repeat on every page. Insets resolve against the
 * fragmentainer box, and a box whose insets are auto takes its static position
 * (CSS2 §10.6.4) from the page it is first reached on.
 */
class FixedPosition extends LayoutHandler {
	#positions = [];
	#nested = [];
	#walk = { rootNode: null, children: null, boxes: null };
	/** @type {(readonly StaticPosition[])[]} Lists returned so far, for `#intern()`. */
	#lists = [];
	/** @type {{ child: LayoutNode, constraintSpace: ConstraintSpace }[]} The fixed boxes this attempt reached. */
	#reached = [];
	#fixedRule = false;
	#possible = true;

	destroy() {
		this.#positions = [];
		this.#nested = [];
		this.#reached = [];
		this.#walk = { rootNode: null, children: null, boxes: null };
		this.#lists = [];
	}

	layoutNode({ node, constraintSpace, breakToken, isRoot }) {
		if (isRoot) this.#reached = [];
		if (!this.#possible || node.position !== "fixed") return;
		if (!breakToken?.isComplete) this.#reached.push({ child: node, constraintSpace });
		return REMOVED;
	}

	discardLayout({ node }) {
		if (this.#reached.length === 0) return;
		this.#reached = this.#reached.filter(({ child }) => !node.element?.contains(child.element));
	}

	matchRule({ rule, wrappers = [] }) {
		const position = rule.style.getPropertyValue("position").trim();
		if (!this.#fixedRule && (
			MAY_BE_FIXED.test(`position:${position}`) ||
			(rule.cssRules?.length > 0 && MAY_BE_FIXED.test(rule.cssText))
		)) {
			this.#fixedRule = true;
		}
		if (!position || !wrappersActive(wrappers)) return;
		const important = rule.style.getPropertyPriority("position") === "important";
		const layer = layerOf(wrappers);
		for (const selector of splitSelectorList(rule.selectorText)) {
			this.#positions.push({ selector, position, important, layer, spec: selectorSpecificity(selector) });
		}
	}

	prepareContent({ content }) {
		const selectors = ["[style*=fixed i]"];
		for (const rule of this.#positions) {
			if (rule.position === "fixed") selectors.push(rule.selector);
		}
		this.#possible = this.#fixedRule || content.querySelector(INLINE_CANDIDATES) !== null;
		const candidates = content.querySelectorAll(`:is(${selectors.join(",")})`);
		this.#nested = [];
		const fixed = new Set();
		if (candidates.length) {
			this.#positions.sort((a, b) =>
				a.important - b.important || compareSpecificity(a.spec, b.spec),
			);
			let lastFixed;
			for (const el of candidates) {
				if (lastFixed?.contains(el) || !this.#isFixed(el)) continue;
				lastFixed = el;
				fixed.add(el);
				if (el.parentNode !== content) this.#nested.push(el);
			}
		}
		for (const el of content.children) {
			if (fixed.has(el)) {
				this.stamps.setAttribute(el, PERSISTENT_ATTR, MARKER_OWNER);
			} else {
				clearPersistent(el, MARKER_OWNER);
			}
		}
	}

	#isFixed(el) {
		const normal = [];
		const important = [];
		for (const rule of this.#positions) {
			try {
				if (!el.matches(rule.selector)) continue;
			} catch {
				continue;
			}
			(rule.important ? important : normal).push({ value: rule.position, layer: rule.layer });
		}
		const inline = el.style.position;
		if (inline) {
			const target = el.style.getPropertyPriority("position") === "important" ? important : normal;
			target.push({ value: inline, layer: STYLE_ATTRIBUTE });
		}
		return cascadedValue([...normal, ...important], { initial: "static" }) === "fixed";
	}

	/**
	 * The fixed boxes of the flow, by source element. A nested box of a segment
	 * that is not being measured has no layout node.
	 *
	 * @param {LayoutNode} rootNode
	 * @returns {Map<Element, { container: LayoutNode, child: LayoutNode }|null>|null}
	 *   Null when there are none
	 */
	#fixedBoxes(rootNode) {
		const children = rootNode.children;
		if (this.#walk.rootNode === rootNode && this.#walk.children === children) {
			return this.#walk.boxes;
		}
		if (!this.#fixedRule && rootNode.element) {
			this.#possible = rootNode.element.querySelector(INLINE_CANDIDATES) !== null;
		}
		const boxes = new Map();
		const collect = (container) => {
			for (const child of container.children) {
				if (child.element && !child.element.isConnected) continue;
				if (child.position === "fixed") boxes.set(child.element, { container, child });
				else collect(child);
			}
		};
		if (this.#possible) {
			collect(rootNode);
			for (const source of this.#nested) {
				if (!source.isConnected) boxes.set(source, null);
			}
		}
		this.#walk = { rootNode, children, boxes: boxes.size > 0 ? boxes : null };
		return this.#walk.boxes;
	}

	beforeLayout({ node, constraintSpace, breakData: recorded = [] }) {
		if (constraintSpace.fragmentationType !== FRAGMENTATION_PAGE) return null;
		const boxes = this.#fixedBoxes(node);
		return boxes && { data: { node, boxes, recorded } };
	}

	afterLayout({ fragment, data, constraintSpace }) {
		if (!data) return null;
		const { node, boxes, recorded } = data;
		let boundary;
		const isReached = (source) => {
			boundary ??= this.context?.sourceOrder?.boundary(fragment.breakToken);
			return !boundary?.isAtOrAfter(source);
		};

		const known = new Map(recorded.map((position) => [position.source, position]));
		const next = [...recorded];
		for (const box of this.#reached) {
			const source = box.child.element;
			// A top-level box is measured with every segment, so it can be
			// reached before its source position and again after it.
			if (known.has(source) || !boxes.get(source) || !isReached(source)) continue;
			// Offsets inside a column or an unfragmented box are not page offsets.
			if (box.constraintSpace.fragmentationType !== FRAGMENTATION_PAGE) continue;
			const { container } = boxes.get(source);
			const position = {
				source,
				isNested: container !== node,
				blockStart: this.#staticBlockStart(box, container, node, constraintSpace),
				...this.#staticInlineEdges(box.child, container, node),
			};
			// A box after content that fills the page belongs to the next one.
			const isPastEnd = position.blockStart >= box.constraintSpace.fragmentainerBlockSize;
			known.set(source, isPastEnd ? { ...position, blockStart: Infinity } : position);
			next.push(isPastEnd ? { ...position, blockStart: 0 } : position);
		}

		const positions = Array.from(boxes, ([source, box]) => known.get(source) ?? {
			source,
			isNested: box?.container !== node,
			blockStart: isReached(source) ? 0 : Infinity,
			inlineStart: 0,
			inlineEnd: 0,
			direction: this.context?.axes?.direction ?? "ltr",
		});
		return {
			data: this.#intern(positions),
			breakData: next.length > 0 ? this.#intern(next) : undefined,
		};
	}

	/**
	 * The engine compares handler values by identity, so equal lists have to be
	 * the same object for a fragmentainer to count as unchanged.
	 *
	 * @param {readonly StaticPosition[]} positions
	 * @returns {readonly StaticPosition[]}
	 */
	#intern(positions) {
		const equal = this.#lists.find((list) => positionsEqual(list, positions));
		if (equal) return equal;
		this.#lists.push(positions);
		return positions;
	}

	/**
	 * The recorded offset is below the box's own margin, which the composed copy
	 * applies again.
	 *
	 * @param {{ child: LayoutNode, constraintSpace: ConstraintSpace }} box
	 * @param {LayoutNode} container
	 * @param {LayoutNode} rootNode
	 * @param {ConstraintSpace} pageSpace
	 * @returns {number}
	 */
	#staticBlockStart({ child, constraintSpace }, container, rootNode, pageSpace) {
		const offset = constraintSpace.blockOffsetInFragmentainer;
		const margin = child.marginBlockStart || 0;
		if (margin === 0) return offset;
		const bodyMargin = container === rootNode ? pageSpace.bodyMarginBlockStart || 0 : 0;
		const preceding = precedingMargin(container, child) ?? bodyMargin;
		return offset - collapseMargins(preceding, margin) + preceding;
	}

	/**
	 * @param {LayoutNode} child
	 * @param {LayoutNode} container
	 * @param {LayoutNode} rootNode
	 * @returns {{ inlineStart: number, inlineEnd: number, direction: string }}
	 */
	#staticInlineEdges(child, container, rootNode) {
		const parent = child.element.parentElement;
		const { writingMode, direction: flowDirection } = this.context?.axes ?? flowAxes();
		const { direction } = getComputedStyle(parent);
		const page = rootNode.element.getBoundingClientRect();
		const box = parent.getBoundingClientRect();
		const { inlineStartSide, inlineEndSide } = flowAxes(writingMode, direction);
		const start = Math.abs(box[inlineStartSide] - page[inlineStartSide]) + container.edges.inlineStart;
		const end = Math.abs(box[inlineEndSide] - page[inlineEndSide]) + container.edges.inlineEnd;
		return direction === flowDirection
			? { inlineStart: start, inlineEnd: end, direction }
			: { inlineStart: end, inlineEnd: start, direction };
	}

	renderFragment({ element: page, fragment, data: positions }) {
		if (!positions) return;
		page.style.setProperty("position", "relative");
		const cloneMap = this.context?.cloneMap ?? null;
		if (cloneMap && positions.some(({ isNested }) => isNested)) {
			const sources = new Set(positions.map(({ source }) => source));
			for (const el of page.querySelectorAll("*")) {
				if (sources.has(cloneMap.get(el))) el.remove();
			}
		}
		// The body margin the page element carries is part of the layout offsets.
		const bodyMargin = fragment.isFirst ? fragment.bodyMarginOffset ?? 0 : 0;
		for (const { source, blockStart, inlineStart, inlineEnd, direction } of positions) {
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
			const clone = cloneElement(source, true);
			cloneMap?.trackDeep(clone, source);
			clone.dataset.fixedCopy = "";
			clone.style.setProperty("position", "absolute");
			container.append(spacer, clone);
			frame.append(container);
			page.append(frame);
		}
	}
}

export { FixedPosition };
