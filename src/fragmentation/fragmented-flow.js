import { locate } from "./locate.js";
import { CloneMap } from "./clone-map.js";
import { ensureFlowContext } from "./flow-context.js";
import { resolveContent, resolveFragmentainer, serializeFragmentTree } from "./resolve-fragmentainer.js";

/** @import { HandlerRegistry } from "../handlers/registry.js" */
/** @import { Fragment } from "./fragment.js" */
/** @import { FragmentTree } from "./compositor.js" */
/** @import { Measurer } from "../measurement/measurer.js" */

/**
 * Find where the next flow starts. Fixed spaces report the remaining size
 * on the first fragment, so use their full size when adding the incoming offset.
 *
 * @param {Fragment[]} fragments - All fragments, including any retained by reflow.
 * @param {number} first - Index of the first fragmentainer.
 * @param {number} startOffset - Block space already consumed in it, in CSS pixels.
 * @param {number} [fragmentainerBlockSize] - Full block size for a fixed space.
 * @returns {{ fragmentainerIndex: number, blockOffset: number }}
 */
export function flowContinuation(fragments, first, startOffset, fragmentainerBlockSize) {
	const last = fragments.at(-1);
	if (!last) return { fragmentainerIndex: first, blockOffset: startOffset };
	const index = first + fragments.length - 1;
	const offset = last.blockSize + (fragments.length === 1 ? startOffset : 0);
	const size = fragmentainerBlockSize ?? last.constraints?.contentArea?.blockSize ?? 0;
	return offset >= size
		? { fragmentainerIndex: index + 1, blockOffset: 0 }
		: { fragmentainerIndex: index, blockOffset: offset };
}

/**
 * Content laid out across the fragmentainers of a Fragmenter. Iteration
 * composes the selected fragments once, in order.
 *
 * @returns {FragmentedFlow} An iterable fragmented flow
 */
export class FragmentedFlow extends Iterator {
	#fragments;
	#previous = null;
	#contentStyles;
	#handlers;
	#resolvesFragmentainerData;
	#allFragments;
	#rangeStart;
	#resolvedThrough = -1;
	#indexOffset = 0;
	#startOffset;
	#fragmentainerBlockSize;

	#position;
	#stop;
	#exhausted = false;
	#signal;
	#liveProperties;
	#onContainerCreated;
	#content;
	#measurer;
	#getCssText;

	/**
	 * @param {Fragment[]} fragments
	 * @param {{ sheets: CSSStyleSheet[] }|null} contentStyles
	 * @param {object} [range]
	 * @param {number} [range.start=0] - First fragment to compose.
	 * @param {number} [range.stop] - Exclusive end index. Defaults to the fragment count.
	 * @param {Fragment|null} [range.previous] - Fragment preceding
	 *   `fragments[0]`. Preserves counters and split decorations across a reflow.
	 * @param {Fragment[]} [range.allFragments] - Full flow for resolving state carried into a reflow range.
	 * @param {HandlerRegistry|null} [range.handlers]
	 * @param {number} [range.indexOffset=0] - Absolute index of `fragments[0]`.
	 * @param {number} [range.startOffset=0] - Space already occupied in the first fragmentainer.
	 * @param {number} [range.fragmentainerBlockSize] - Full size when no resolver supplies it.
	 * @param {AbortSignal} [range.signal] - Invalidates unfinished iteration.
	 * @param {ReadonlyMap<string, string>|null} [range.liveProperties] - Active live custom properties.
	 * @param {((el: Element) => void)|null} [range.onContainerCreated] - Notified with each created `<fragment-container>`.
	 * @param {DocumentFragment|Element|null} [range.content] - Source that `toJSON()` indexes.
	 * @param {Measurer|null} [range.measurer] - Measurer of the content, for `toJSON()`.
	 * @param {(() => string)|null} [range.getCssText] - Builds the UA layer and composite rules for `toJSON()`.
	 */
	constructor(
		fragments,
		contentStyles,
		{ start = 0, stop, previous = null, allFragments = fragments, handlers = null, indexOffset = 0, signal,
			startOffset = 0, fragmentainerBlockSize,
			liveProperties = null, onContainerCreated = null, content = null, measurer = null, getCssText = null } = {},
	) {
		super();
		this.#fragments = fragments;
		this.#previous = previous;
		this.#contentStyles = contentStyles;
		this.#handlers = handlers ? [...handlers] : [];
		this.#resolvesFragmentainerData = handlers?.resolvesFragmentainerData ?? false;
		this.#allFragments = allFragments;
		this.#rangeStart = allFragments.length - fragments.length;
		this.#indexOffset = indexOffset;
		this.#startOffset = startOffset;
		this.#fragmentainerBlockSize = fragmentainerBlockSize;
		this.#position = start;
		this.#stop = stop;
		this.#signal = signal;
		this.#liveProperties = liveProperties;
		this.#onContainerCreated = onContainerCreated;
		this.#content = content;
		this.#measurer = measurer;
		this.#getCssText = getCssText;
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
		return { value: this.#createFragmentainer(this.#position++), done: false };
	}

	/** @returns {Fragment[]} */
	get fragments() {
		return this.#fragments;
	}

	/**
	 * Read one fragment without composing its container.
	 *
	 * @param {number} index - Position in this flow. Negative indices count from the end.
	 * @returns {Fragment|undefined}
	 */
	fragmentAt(index) {
		return this.#fragments.at(index);
	}

	/**
	 * Resume point for subsequent content, including pages retained by reflow.
	 *
	 * @returns {{ fragmentainerIndex: number, blockOffset: number }}
	 */
	get continuation() {
		return flowContinuation(
			this.#allFragments, this.#indexOffset - this.#rangeStart, this.#startOffset, this.#fragmentainerBlockSize,
		);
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
	 * Export the entire flow as a JSON-compatible tree for transfer to
	 * a Compositor without creating any fragment containers. Keep the source DOM
	 * and author sheets for composition. When a handler mutates content in
	 * `prepareContent()` and reverts it in `restoreContent()`, clone the flow's
	 * `contentRoot` before `destroy()` or apply the same mutations to the target
	 * source.
	 *
	 * @param {object} [options]
	 * @param {Element[]} [options.additionalSources] - Roots outside the main content used by parallel flows
	 * @throws {DOMException} `AbortError` if the owning Fragmenter has since
	 *   replaced or destroyed the layout.
	 * @throws {TypeError} If a handler supplies data that JSON cannot represent.
	 * @returns {FragmentTree} Fragmentainers and shared composition data
	 */
	toJSON({ additionalSources = [] } = {}) {
		this.#signal?.throwIfAborted();
		if (!this.#contentStyles) throw new Error("Only a live flow with a DOM source can be serialized");
		const fragmentainers = this.#allFragments.values().map((_, position) => this.#resolveFragmentainer(position));
		try {
			const content = typeof this.#content === "function" ? this.#content() : this.#content;
			return serializeFragmentTree([content, ...additionalSources], fragmentainers, this.#handlers, this.#measurer, {
				liveProperties: this.#liveProperties,
				getCssText: this.#getCssText,
			});
		} finally {
			// Export advances handler state past the iterator, even if a later record fails.
			this.#resolvedThrough = -1;
		}
	}

	#createFragmentainer(index) {
		const fragment = this.#fragments[index];
		const fragmentainer = this.#resolveFragmentainer(this.#rangeStart + index);
		const cloneMap = fragment.node ? ensureFlowContext(fragment.node).cloneMap : new CloneMap();
		return fragmentainer.compose(cloneMap, {
			handlers: this.#handlers,
			parallelFlows: fragment.flowFragments?.map(({ flow }) => flow),
			liveProperties: this.#liveProperties,
			onContainerCreated: this.#onContainerCreated,
		});
	}

	#resolveFragmentainer(position) {
		this.#signal?.throwIfAborted();
		const previousOf = (i) => i > 0 ? this.#allFragments[i - 1] : this.#rangeStart ? null : this.#previous;
		const resolve = (i) => resolveFragmentainer(
			this.#allFragments[i],
			previousOf(i),
			this.#indexOffset - this.#rangeStart + i,
			this.#handlers,
		);
		if (this.#resolvesFragmentainerData) {
			for (let i = this.#resolvedThrough + 1; i < position; i++) resolve(i);
		}
		const fragmentainer = resolve(position);
		resolveContent(fragmentainer, this.#allFragments[position], previousOf(position), this.#handlers);
		this.#resolvedThrough = position;
		return fragmentainer;
	}
}
