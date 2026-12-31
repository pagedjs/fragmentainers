import { defineElement } from "./define.js";
import { removeTypedAttribute, resolveTypedAttrs, setTypedAttribute } from "../styles/typed-attr.js";

/** @import { Fragment } from "../fragmentation/fragment.js" */

const HOST_STYLES = resolveTypedAttrs(`
  :host {
    display: block;
    overflow: clip;
    contain: size layout style;
    /* Orthogonal to its page box (a vertical flow in a horizontal page), an
       auto inline size would shrink to the size-contained zero content. */
    inline-size: stretch;
    block-size: 100%;
    columns: auto !important;
  }
  :host(:is([data-block-flow="rl"], [data-block-flow="lr"])) {
    /* CSS2 §10.3.3: in a horizontal page box this block axis is the page's
       inline axis, where a 100% size over-constrains the margins and the
       right one, block-start in vertical-rl, is ignored. Stretching keeps the
       body margin at block-start; the block-end margin, unseen overflow in
       horizontal-tb, is zeroed so it takes no room from the content. */
    block-size: stretch;
    margin-block-end: 0 !important;
  }
  slot {
    /* Slot formatting context: descendant margins stay inside the content area. */
    display: flow-root;
    block-size: 100%;
  }
  slot[data-reserved-block-start] {
    /* The padding is on the slot because absolutely positioned content is
       placed against the host's padding box and has to stay at its edge. */
    box-sizing: border-box;
    padding-block-start: attr(data-reserved-block-start px);
  }
  :host([data-places-children]) slot {
    display: grid;
    grid: 0 / 100%;
    align-content: start;
    gap: 0;
  }
`);

// One shared constructable sheet for every page's shadow root, so the host
// styles are parsed once rather than per fragment-container instance.
let hostSheet = null;

/**
 * Visible container for one composed fragmentainer.
 *
 * Output remains in the light DOM so hash navigation and PDF link annotations
 * work natively. The shadow root provides only a slot and structural styles;
 * observers target the slot because the host itself is size-contained. Style
 * containment isolates the counter values set on each fragment.
 *
 * @element fragment-container
 * @returns {FragmentContainerElement} Fragment container element
 */
export class FragmentContainerElement extends HTMLElement {
	#shadow;
	#slot;
	#fragmentIndex = -1;
	#resizeObserver = null;
	#mutationObserver = null;
	#mutationBuffer = [];
	#notifyPending = false;
	#expectedBlockSize = null;
	#overflowThreshold = 0;
	#namedPage = null;
	#constraints = null;
	/** @type {(() => void)|null} Called once, the first time the element is connected. */
	onConnected = null;

	constructor() {
		super();
		this.#shadow = this.attachShadow({ mode: "open" });
		if (!hostSheet) {
			hostSheet = new CSSStyleSheet();
			hostSheet.replaceSync(HOST_STYLES);
		}
		this.#shadow.adoptedStyleSheets = [hostSheet];
		this.#slot = document.createElement("slot");
		this.#shadow.appendChild(this.#slot);
	}

	connectedCallback() {
		this.setAttribute("role", "none");
		const { onConnected } = this;
		this.onConnected = null;
		onConnected?.();
	}

	/** @returns {number} Zero-based fragmentainer index, reflected in `data-fragment`. */
	get fragmentIndex() {
		return this.#fragmentIndex;
	}
	set fragmentIndex(idx) {
		this.#fragmentIndex = idx;
		this.dataset.fragment = idx;
	}

	/** @returns {string|null} CSS page name, reflected in `data-page-name` when set. */
	get namedPage() {
		return this.#namedPage;
	}
	set namedPage(value) {
		this.#namedPage = value || null;
		if (this.#namedPage) {
			this.dataset.pageName = this.#namedPage;
		} else {
			delete this.dataset.pageName;
		}
	}

	/** @returns {number} Block-start space kept clear of in-flow content, in CSS pixels. */
	get reservedBlockStart() {
		return Number(this.#slot.dataset.reservedBlockStart ?? 0);
	}
	set reservedBlockStart(value) {
		if (value > 0) {
			setTypedAttribute(this.#slot, "data-reserved-block-start", value);
		} else {
			removeTypedAttribute(this.#slot, "data-reserved-block-start");
		}
	}

	/** @returns {Fragment["constraints"]} Resolved fragmentainer geometry. */
	get constraints() {
		return this.#constraints;
	}
	set constraints(value) {
		this.#constraints = value || null;
	}

	/**
	 * Coalesce multiple observer fires into one fragment-change event.
	 * Uses queueMicrotask so a mutation that also causes a resize
	 * dispatches only once.
	 */
	#scheduleNotify() {
		if (this.#notifyPending) return;
		this.#notifyPending = true;
		queueMicrotask(() => {
			this.#notifyPending = false;
			this.dispatchEvent(
				new CustomEvent("fragment-change", {
					bubbles: true,
					detail: { index: this.#fragmentIndex },
				}),
			);
		});
	}

	/**
	 * Check whether the rendered content height diverges from the
	 * layout-computed expected size. Dispatches an `overflow` event
	 * when the rendered output is taller than what layout predicted.
	 */
	#checkOverflow(entries) {
		if (this.#expectedBlockSize === null) return;
		for (const entry of entries) {
			// The border box includes the block-start space handlers reserved.
			const renderedBlockSize = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
			const delta = renderedBlockSize - this.#expectedBlockSize;
			if (delta > this.#overflowThreshold) {
				this.dispatchEvent(
					new CustomEvent("overflow", {
						bubbles: true,
						detail: {
							index: this.#fragmentIndex,
							expectedBlockSize: this.#expectedBlockSize,
							renderedBlockSize,
							overflow: delta,
						},
					}),
				);
			}
		}
	}

	/**
	 * Observe slot resizes and light DOM mutations to dispatch
	 * `fragment-change` and `overflow` events.
	 */
	startObserving() {
		if (this.#resizeObserver) return;
		requestAnimationFrame(() => {
			this.#resizeObserver = new ResizeObserver((entries) => {
				this.#checkOverflow(entries);
				this.#scheduleNotify();
			});
			this.#resizeObserver.observe(this.#slot);

			this.#mutationObserver = new MutationObserver((mutations) => {
				this.#mutationBuffer.push(...mutations);
				this.#scheduleNotify();
			});
			this.#mutationObserver.observe(this, {
				childList: true,
				subtree: true,
				characterData: true,
				attributes: true,
			});
		});
	}

	stopObserving() {
		this.#resizeObserver?.disconnect();
		this.#resizeObserver = null;
		this.#mutationObserver?.disconnect();
		this.#mutationObserver = null;
		this.#mutationBuffer = [];
	}

	/**
	 * Return and drain all buffered MutationRecords, plus any
	 * pending undelivered records from the observer.
	 * @returns {MutationRecord[]}
	 */
	takeMutationRecords() {
		if (this.#mutationObserver) {
			this.#mutationBuffer.push(...this.#mutationObserver.takeRecords());
		}
		return this.#mutationBuffer.splice(0);
	}

	disconnectedCallback() {
		this.stopObserving();
	}

	/**
	 * Set the expected block size from layout. The ResizeObserver
	 * compares the rendered content height against this value to
	 * detect when rendering diverges from the layout computation.
	 *
	 * @param {number} blockSize — constraint area height
	 */
	set expectedBlockSize(blockSize) {
		this.#expectedBlockSize = blockSize;
	}

	/**
	 * Set the overflow threshold. The `overflow` event only fires
	 * when the delta exceeds this value (e.g. one line height).
	 *
	 * @param {number} threshold — minimum delta in px to trigger event
	 */
	set overflowThreshold(threshold) {
		this.#overflowThreshold = threshold;
	}
}

defineElement("fragment-container", FragmentContainerElement);
