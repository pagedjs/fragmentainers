import { LayoutHandler } from "./handler.js";
import { markPersistent, clearPersistent, PERSISTENT_ATTR } from "../markers.js";
import { ConstraintSpace } from "../fragmentation/constraint-space.js";
import { FRAGMENTATION_NONE, FRAGMENTATION_PAGE } from "../fragmentation/constraint-space.js";
import { compareSpecificity, selectorSpecificity, splitSelectorList } from "../styles/selector-utils.js";
import { wrappersActive } from "../styles/walk-rules.js";
import { STYLE_ATTRIBUTE, cascadedValue, layerOf } from "../styles/css-wide-keywords.js";
import { HORIZONTAL_AXES } from "../layout/flow-axes.js";

const MARKER_OWNER = "fixed-position";

// A position value that can compute to fixed: the keyword itself, a
// substitution, or a CSS-wide keyword that inherits or rolls back.
const MAY_BE_FIXED = /\bposition\s*:[^;}]*(fixed|var\(|inherit|unset|revert)/i;
// Content that can make an element fixed without a processed rule.
const INLINE_CANDIDATES = "[style*=fixed i], [style*=\"var(\" i], style, link";

const ANCHOR_BLOCK_START = "block-start";
const ANCHOR_BLOCK_END = "block-end";
const ANCHOR_OVERLAY = "overlay";

/**
 * Classify which edge of the page a fixed element anchors to.
 * Reads the element's specified (inline) styles rather than computed
 * values, because computed style resolves `top` from `bottom + height`
 * even when the author only specified `bottom`.
 *
 * @param {HTMLElement} element - The DOM element
 * @param {import("../layout/flow-axes.js").FlowAxes} axes - The flow's axes,
 *   which give the physical insets at its block start and end
 * @returns {string} ANCHOR_BLOCK_START | ANCHOR_BLOCK_END | ANCHOR_OVERLAY
 */
function classifyAnchorEdge(element, axes) {
	const specified = element.style;
	const isSet = (property) => {
		const value = specified.getPropertyValue(property);
		return value !== "" && value !== "auto";
	};
	const hasStart = isSet(axes.blockStartSide) || isSet("inset-block-start");
	const hasEnd = isSet(axes.blockEndSide) || isSet("inset-block-end");

	if (hasEnd && !hasStart) return ANCHOR_BLOCK_END;
	if (hasStart) return ANCHOR_BLOCK_START;
	return ANCHOR_OVERLAY;
}

/**
 * Layout module for position: fixed elements in paged media.
 *
 * CSS 2.1 §9.6.1 requires that fixed-positioned boxes repeat on every
 * page. This module claims fixed children from normal flow, reserves
 * space at the block-start/block-end of each page, and clones the
 * elements into every rendered fragmentainer.
 *
 * Only active in page fragmentation — fixed elements are viewport-relative
 * in column/region contexts and don't participate in those flows.
 *
 * @returns {FixedPosition} Fixed-position layout handler
 */
class FixedPosition extends LayoutHandler {
	#positions = [];
	#nested = [];
	// Marked element → the marker value it had before, null when absent.
	#marked = new Map();
	#walk = { rootNode: null, children: null, nodes: [] };
	// Whether a processed rule, at any nesting depth or in any group, can
	// make an element fixed.
	#fixedRule = false;
	// Whether any element can compute position: fixed; false skips the walk.
	#possible = true;

	resetRules() {
		this.#positions = [];
		this.#nested = [];
		this.#fixedRule = false;
	}

	destroy() {
		this.#nested = [];
		this.#marked.clear();
		this.#walk = { rootNode: null, children: null, nodes: [] };
	}

	claim({ node }) {
		return this.#possible && node.position === "fixed";
	}

	matchRule({ rule, wrappers = [] }) {
		const position = rule.style.getPropertyValue("position").trim();
		// The rule walk stops at style rules, and skips inactive groups only
		// for the selector list below: nested rules are read from the text.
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
		// Detached segments have no computed styles. Resolve only candidates for fixed positioning.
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
				// Document order: the previous fixed box's deep clone covers its descendants.
				if (lastFixed?.contains(el) || !this.#isFixed(el)) continue;
				lastFixed = el;
				fixed.add(el);
				if (el.parentNode !== content) this.#nested.push(el);
			}
		}
		for (const el of content.children) {
			if (fixed.has(el)) {
				if (!this.#marked.has(el)) this.#marked.set(el, el.getAttribute(PERSISTENT_ATTR));
				markPersistent(el, MARKER_OWNER);
			} else {
				// Content may be re-prepared after a style change; drop a
				// marker this handler set on a previous run, never a caller's.
				clearPersistent(el, MARKER_OWNER);
			}
		}
	}

	restoreContent() {
		for (const [el, previous] of this.#marked) {
			if (el.getAttribute(PERSISTENT_ATTR) !== MARKER_OWNER) continue;
			if (previous === null) el.removeAttribute(PERSISTENT_ATTR);
			else el.setAttribute(PERSISTENT_ATTR, previous);
		}
		this.#marked.clear();
	}

	/**
	 * Whether the element's declared `position` cascades to `fixed`. Detached
	 * segments have no computed style, so the rules are matched by hand.
	 *
	 * @param {Element} el
	 * @returns {boolean}
	 */
	#isFixed(el) {
		// #positions is in ascending cascade order; the style attribute follows
		// the rules of its importance.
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
		// CSS Positioned Layout 3 §2: not inherited, initial `static`.
		// Inherit: only a fixed parent would matter, and its deep clone already
		// covers the child.
		return cascadedValue([...normal, ...important], { initial: "static" }) === "fixed";
	}

	/**
	 * The fixed-position boxes in the layout tree, at any depth. A fixed box
	 * is monolithic, so its own subtree is not searched. Disconnected nodes
	 * (the segmented measurer's lookahead boundary) are skipped: their
	 * children have not been styled yet.
	 *
	 * The walk visits every node, so it runs once per tree arrangement rather
	 * than once per fragmentainer, which would make layout quadratic in the
	 * source size. Only `setChildren` on the root re-arranges a live tree
	 * (segment swaps, measurer reattach), and it always installs a new child
	 * array; a rebuilt tree is a new root.
	 *
	 * @param {LayoutNode} rootNode
	 * @returns {LayoutNode[]}
	 */
	#fixedNodes(rootNode) {
		const children = rootNode.children;
		if (this.#walk.rootNode === rootNode && this.#walk.children === children) {
			return this.#walk.nodes;
		}
		const nodes = [];
		if (!this.#fixedRule && rootNode.element) {
			this.#possible = rootNode.element.querySelector(INLINE_CANDIDATES) !== null;
		}
		if (!this.#possible) {
			this.#walk = { rootNode, children, nodes };
			return nodes;
		}
		const collect = (node) => {
			for (const child of node.children) {
				if (child.element && !child.element.isConnected) continue;
				if (this.claim({ node: child })) nodes.push(child);
				else collect(child);
			}
		};
		collect(rootNode);
		this.#walk = { rootNode, children, nodes };
		return nodes;
	}

	beforeContentLayout({ rootNode, constraintSpace, layoutChild }) {
		if (constraintSpace.fragmentationType !== FRAGMENTATION_PAGE) return null;

		let reservedBlockStart = 0;
		let reservedBlockEnd = 0;
		const placed = new Map();
		let hasNested = false;
		const axes = this.context?.axes ?? HORIZONTAL_AXES;

		for (const child of this.#fixedNodes(rootNode)) {
			if (child.element && !child.element.isConnected) continue;
			const fixedSpace = new ConstraintSpace({
				availableInlineSize: constraintSpace.availableInlineSize,
				availableBlockSize: constraintSpace.fragmentainerBlockSize,
				fragmentainerBlockSize: constraintSpace.fragmentainerBlockSize,
				fragmentationType: FRAGMENTATION_NONE,
			});

			const result = layoutChild(child, fixedSpace);

			let anchorEdge = ANCHOR_OVERLAY;
			if (child.element) {
				anchorEdge = classifyAnchorEdge(child.element, axes);
			}

			const nested = child.element?.parentElement !== rootNode.element;
			if (nested) hasNested = true;
			placed.set(child.element, { anchorEdge, nested });

			if (anchorEdge === ANCHOR_BLOCK_START) {
				reservedBlockStart += result.fragment.blockSize;
			} else if (anchorEdge === ANCHOR_BLOCK_END) {
				reservedBlockEnd += result.fragment.blockSize;
			}
		}
		// A nested box in a detached segment repeats without a live layout node.
		for (const source of this.#nested) {
			if (!source.isConnected) {
				placed.set(source, { anchorEdge: classifyAnchorEdge(source, axes), nested: true });
			}
		}

		return {
			reservedBlockStart,
			reservedBlockEnd,
			compose:
				placed.size > 0
					? ({ element: wrapper }) => {
							wrapper.style.setProperty("position", "relative");
							const cloneMap = rootNode.hasContext ? rootNode.context.cloneMap : null;
							// A parent with only fixed children is composed as a deep-cloned leaf.
							if (hasNested && cloneMap) {
								for (const el of wrapper.querySelectorAll("*")) {
									if (placed.has(cloneMap.get(el))) el.remove();
								}
							}
							for (const [source, { anchorEdge, nested }] of placed) {
								const clone = source.cloneNode(true);
								cloneMap?.trackDeep(clone, source);
								clone.style.setProperty("position", "absolute");
								// An inline `!important` physical inset on the same side would
								// outrank the logical writes below.
								clone.style.removeProperty(axes.blockStartSide);
								clone.style.removeProperty(axes.blockEndSide);
								if (!nested) {
									clone.style.removeProperty(axes.inlineStartSide);
									clone.style.removeProperty(axes.inlineEndSide);
									clone.style.setProperty("inset-inline-start", "0");
									clone.style.setProperty("inset-inline-end", "0");
								}
								if (anchorEdge === ANCHOR_BLOCK_END) {
									clone.style.setProperty("inset-block-start", "auto");
									clone.style.setProperty("inset-block-end", "0");
								} else {
									clone.style.setProperty("inset-block-start", "0");
									clone.style.setProperty("inset-block-end", "auto");
								}
								wrapper.appendChild(clone);
							}
						}
					: null,
		};
	}
}

export { FixedPosition };
