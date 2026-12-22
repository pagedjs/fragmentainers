import { locate } from "./locate.js";
import { restoreComposedCounters } from "./counter-state.js";
import { HORIZONTAL_AXES } from "../layout/flow-axes.js";

/** @import { HandlerRegistry } from "../handlers/registry.js" */
/** @import { Fragment } from "./fragment.js" */

// Default overflow threshold: browser default line height (16px * 1.2).
// Used when the fragment's root node has no computed lineHeight.
export const DEFAULT_OVERFLOW_THRESHOLD = 16 * 1.2;

/**
 * Single-use iterator over the selected fragmentainers.
 *
 * @returns {FragmentationContext} Fragmented-flow iterator
 */
export class FragmentationContext extends Iterator {
	#fragments;
	#previous = null;
	#contentStyles;
	#handlers;
	#indexOffset = 0;

	#position;
	#stop;
	#started = false;
	#exhausted = false;
	#signal;
	#layoutFragments;
	#layoutIndexOffset;
	#liveProperties;
	#onContainerCreated;

	/**
	 * @param {Fragment[]} fragments
	 * @param {{ sheets: CSSStyleSheet[] }|null} contentStyles
	 * @param {object} [range]
	 * @param {number} [range.start=0] - First fragment to compose.
	 * @param {number} [range.stop] - Exclusive end index. Defaults to the fragment count.
	 * @param {Fragment|null} [range.previous] - Fragment preceding
	 *   `fragments[0]`. Preserves counters and split decorations across a reflow.
	 * @param {HandlerRegistry|null} [range.handlers]
	 * @param {number} [range.indexOffset=0] - Absolute index of `fragments[0]`.
	 * @param {AbortSignal} [range.signal] - Invalidates unfinished iteration.
	 * @param {Fragment[]} [range.layoutFragments] - Full layout including the retained prefix.
	 * @param {number} [range.layoutIndexOffset] - Absolute index of the first fragment in the full layout.
	 * @param {ReadonlyMap<string, string>|null} [range.liveProperties] - Active live custom properties.
	 * @param {((el: Element) => void)|null} [range.onContainerCreated] - Notified with each created `<fragment-container>`.
	 */
	constructor(
		fragments,
		contentStyles,
		{ start = 0, stop, previous = null, handlers = null, indexOffset = 0, signal,
			layoutFragments = fragments, layoutIndexOffset = indexOffset,
			liveProperties = null, onContainerCreated = null } = {},
	) {
		super();
		this.#fragments = fragments;
		this.#previous = previous;
		this.#contentStyles = contentStyles;
		this.#handlers = handlers;
		this.#indexOffset = indexOffset;
		this.#position = start;
		this.#stop = stop;
		this.#signal = signal;
		this.#layoutFragments = layoutFragments;
		this.#layoutIndexOffset = layoutIndexOffset;
		this.#liveProperties = liveProperties;
		this.#onContainerCreated = onContainerCreated;
	}

	/**
	 * Compose the next selected fragmentainer, after its layout has settled.
	 *
	 * @throws {DOMException} `AbortError` if the owning Fragmenter called
	 *   `flow()`, `reflow()`, `layout(true)` or `destroy()` before exhaustion.
	 * @returns {IteratorResult<Element>} The next element or exhaustion.
	 */
	next() {
		if (this.#exhausted) return { value: undefined, done: true };
		this.#signal?.throwIfAborted();
		if (!this.#contentStyles || this.#position >= Math.min(this.#stop ?? this.#fragments.length, this.#fragments.length)) {
			this.#exhausted = true;
			return { value: undefined, done: true };
		}
		if (!this.#started) {
			this.#started = true;
			// Streaming passes the flow's live array, so lookups see fragments
			// laid out after composition began.
			const fragments = this.#layoutFragments;
			const indexOffset = this.#layoutIndexOffset;
			this.#handlers?.beforeComposition({
				fromIndex: this.#indexOffset + this.#position,
				fragments,
				indexOffset,
				locate: (element) => locate(fragments, element, { indexOffset }),
			});
		}
		return { value: this.#createFragmentainer(this.#position++), done: false };
	}

	/** @returns {Fragment[]} */
	get fragments() {
		return this.#fragments;
	}

	/** @returns {number} */
	get fragmentainerCount() {
		return this.#fragments.length;
	}

	/**
	 * Locate every fragmentainer occupied by a source element.
	 * @param {Element} element
	 */
	locate(element) {
		return locate(this.#fragments, element, {
			previous: this.#previous,
			indexOffset: this.#indexOffset,
		});
	}

	/**
	 * Create a single <fragment-container> element for the given index.
	 *
	 * @param {number} index - Zero-based fragmentainer index
	 * @returns {Element} A <fragment-container> element
	 */
	#createFragmentainer(index) {
		const fragment = this.#fragments[index];
		const { contentArea } = fragment.constraints;

		const el = document.createElement("fragment-container");
		el.fragmentIndex = this.#indexOffset + index;
		el.constraints = fragment.constraints;
		el.namedPage = fragment.constraints?.namedPage ?? null;
		// Orthogonal boxes: their own margin-block-* runs along the other axis, so
		// the override rules use this to pick the physical margin to truncate.
		el.dataset.flowWritingMode = flowAxesOf(fragment).writingMode;
		if (!fragment.constraints.pageBoxSize) {
			el.style.inlineSize = `${contentArea.inlineSize}px`;
			el.style.blockSize = `${contentArea.blockSize}px`;
		}
		if (this.#liveProperties) {
			for (const [name, value] of this.#liveProperties) {
				el.style.setProperty(name, value);
			}
		}
		this.#onContainerCreated?.(el);

		if (fragment.isFirst) el.setAttribute("data-first", "");
		if (fragment.isFirst && fragment.bodyMarginOffset !== null) {
			el.setAttribute("data-body-margin-offset", fragment.bodyMarginOffset);
		}
		if (fragment.isLast) el.setAttribute("data-last", "");

		const prev = index > 0 ? this.#fragments[index - 1] : this.#previous;
		const counterSnapshot = prev?.counterState ?? null;

		if (fragment.isBlank) {
			el.setAttribute("data-blank-page", "");
			el.expectedBlockSize = contentArea.blockSize;
			el.overflowThreshold = 0;
		} else {
			const prevBreakToken = prev?.breakToken ?? null;
			const content = fragment.build(prevBreakToken);
			restoreComposedCounters(content, fragment, counterSnapshot);
			el.appendChild(content);
			el.reservedBlockStart = fragment.reservedBlockStart;

			this.#handlers?.composeFragment({
				element: el,
				fragment,
				placements: fragment.handlerPlacements,
			});
			if (fragment.flowFragments) {
				for (const { flow, fragment: flowFrag, breakToken } of fragment.flowFragments) {
					flow.compose({ element: el, fragment: flowFrag, breakToken });
				}
			}

			el.expectedBlockSize = contentArea.blockSize;
			el.overflowThreshold = findLastIFCLineHeight(fragment) || DEFAULT_OVERFLOW_THRESHOLD;
		}

		this.#handlers?.afterCompose({ element: el, fragment });
		return el;
	}
}

/**
 * The flow axes of the root fragment's flow, or the horizontal-tb axes when
 * its node has no flow context.
 *
 * @param {Fragment} fragment
 * @returns {import("../layout/flow-axes.js").FlowAxes}
 */
function flowAxesOf(fragment) {
	const node = fragment.node;
	return node?.hasContext ? node.context.axes : HORIZONTAL_AXES;
}

/**
 * Walk the fragment tree bottom-up to find the last (deepest) IFC's
 * cached lineHeight. IFC nodes have lineHeight cached during layout,
 * so this works correctly even after the measurer is released and
 * elements are detached from the DOM.
 */
function findLastIFCLineHeight(fragment) {
	const children = fragment.childFragments;
	for (let i = children.length - 1; i >= 0; i--) {
		const child = children[i];
		if (!child.node) continue;
		if (child.node.isInlineNode) {
			return child.node.lineHeight;
		}
		const result = findLastIFCLineHeight(child);
		if (result) return result;
	}
	return null;
}
