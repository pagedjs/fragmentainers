import { LayoutHandler } from "./handler.js";
import { markPersistent, clearPersistent, PERSISTENT_ATTR } from "../markers.js";
import { ConstraintSpace } from "../fragmentation/constraint-space.js";
import { FRAGMENTATION_NONE, FRAGMENTATION_PAGE } from "../fragmentation/constraint-space.js";
import { compareSpecificity, selectorSpecificity, splitSelectorList } from "../styles/selector-utils.js";
import { wrappersActive } from "../styles/walk-rules.js";

const MARKER_OWNER = "fixed-position";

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
 * @returns {string} ANCHOR_BLOCK_START | ANCHOR_BLOCK_END | ANCHOR_OVERLAY
 */
function classifyAnchorEdge(element) {
	const specified = element.style;
	const hasTop = specified.top !== "" && specified.top !== "auto";
	const hasBottom = specified.bottom !== "" && specified.bottom !== "auto";

	if (hasBottom && !hasTop) return ANCHOR_BLOCK_END;
	if (hasTop) return ANCHOR_BLOCK_START;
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

	resetRules() {
		this.#positions = [];
		this.#nested = [];
	}

	destroy() {
		this.#nested = [];
		this.#marked.clear();
	}

	claim({ node }) {
		return node.position === "fixed";
	}

	matchRule({ rule, wrappers = [] }) {
		const position = rule.style.getPropertyValue("position").trim();
		if (!position || !wrappersActive(wrappers)) return;
		const important = rule.style.getPropertyPriority("position") === "important";
		for (const selector of splitSelectorList(rule.selectorText)) {
			this.#positions.push({ selector, position, important, spec: selectorSpecificity(selector) });
		}
	}

	prepareContent({ content }) {
		// Detached segments have no computed styles. Resolve only candidates for fixed positioning.
		const selectors = ["[style*=fixed i]"];
		for (const rule of this.#positions) {
			if (rule.position === "fixed") selectors.push(rule.selector);
		}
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

	#isFixed(el) {
		const inline = el.style.position;
		const important = el.style.getPropertyPriority("position") === "important";
		for (let i = this.#positions.length - 1; i >= 0; i--) {
			const rule = this.#positions[i];
			if (inline && (important || !rule.important)) return inline === "fixed";
			try {
				if (el.matches(rule.selector)) return rule.position === "fixed";
			} catch {
				continue;
			}
		}
		return inline === "fixed";
	}

	beforeContentLayout({ rootNode, constraintSpace, layoutChild }) {
		if (constraintSpace.fragmentationType !== FRAGMENTATION_PAGE) return null;

		let reservedBlockStart = 0;
		let reservedBlockEnd = 0;
		const placed = new Map();
		let hasNested = false;

		// Walk the full subtree — fixed elements can be at any depth.
		// Don't recurse into fixed elements themselves (they're monolithic).
		// Skip disconnected nodes (e.g. lookahead boundary nodes from the
		// segmented measurer) — their children haven't been styled yet.
		const collect = (node) => {
			for (const child of node.children) {
				if (child.element && !child.element.isConnected) continue;
				if (this.claim({ node: child })) {
					const fixedSpace = new ConstraintSpace({
						availableInlineSize: constraintSpace.availableInlineSize,
						availableBlockSize: constraintSpace.fragmentainerBlockSize,
						fragmentainerBlockSize: constraintSpace.fragmentainerBlockSize,
						fragmentationType: FRAGMENTATION_NONE,
					});

					const result = layoutChild(child, fixedSpace);

					let anchorEdge = ANCHOR_OVERLAY;
					if (child.element) {
						anchorEdge = classifyAnchorEdge(child.element);
					}

					const nested = child.element?.parentElement !== rootNode.element;
					if (nested) hasNested = true;
					placed.set(child.element, { anchorEdge, nested });

					if (anchorEdge === ANCHOR_BLOCK_START) {
						reservedBlockStart += result.fragment.blockSize;
					} else if (anchorEdge === ANCHOR_BLOCK_END) {
						reservedBlockEnd += result.fragment.blockSize;
					}
				} else {
					collect(child);
				}
			}
		};

		collect(rootNode);
		// A nested box in a detached segment repeats without a live layout node.
		for (const source of this.#nested) {
			if (!source.isConnected) {
				placed.set(source, { anchorEdge: classifyAnchorEdge(source), nested: true });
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
								if (!nested) {
									clone.style.setProperty("left", "0");
									clone.style.setProperty("right", "0");
								}
								if (anchorEdge === ANCHOR_BLOCK_END) {
									clone.style.setProperty("top", "auto");
									clone.style.setProperty("bottom", "0");
								} else {
									clone.style.setProperty("top", "0");
									clone.style.setProperty("bottom", "auto");
								}
								wrapper.appendChild(clone);
							}
						}
					: null,
		};
	}
}

export { FixedPosition };
