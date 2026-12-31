import { defineElement } from "./define.js";
import { resolveTypedAttrs } from "../styles/typed-attr.js";

/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */

const MEASURE_HOST_STYLES = resolveTypedAttrs(`
  :host {
    all: initial;
    display: block;
    position: fixed;
    left: -99999px;
    contain: strict;
  }
  slot {
    display: block;
  }
  /* CSS Cascade 5 §6.4.3: an !important declaration in the first layer
     outranks the author's. */
  @layer content-measure {
    html, body, page-ancestors {
      display: contents !important;
    }
    /* CSS Transforms 1 §3: transforms do not affect layout, but client rects
       include them. */
    * {
      transform: none !important;
      rotate: none !important;
      scale: none !important;
      translate: none !important;
    }
  }
  /* With no block-size to fill, column-fill: auto puts everything in the first
     column. A spanner would balance the content before it. */
  [data-one-column] {
    column-fill: auto !important;
    block-size: auto !important;
    max-block-size: none !important;
  }
  [data-one-column] > * * {
    column-span: none !important;
  }
  [data-spanner-inline-size] {
    column-span: none !important;
    inline-size: attr(data-spanner-inline-size px) !important;
    min-inline-size: 0 !important;
    max-inline-size: none !important;
  }
${["min-content", "max-content"].map((size) => `  [data-fixed-inline-size="${size}"] { inline-size: ${size} !important; flex: none !important; }`).join("\n")}
  [data-fixed-inline-size="fit-content"] { inline-size: fit-content !important; }
  [data-fixed-inline-size]:where(:not([data-fixed-inline-size$="content"])) {
    inline-size: attr(data-fixed-inline-size px) !important;
    min-inline-size: attr(data-fixed-inline-size px) !important;
    max-inline-size: attr(data-fixed-inline-size px) !important;
  }
  [data-child-inline-space] {
    inline-size: attr(data-child-inline-space px) !important;
    min-inline-size: 0 !important;
    max-inline-size: none !important;
    /* Each child has the whole space, also in a flex or grid container. */
    grid-template: 100% / 100% !important;
  }
  [data-child-block-space] {
    block-size: attr(data-child-block-space px) !important;
    min-block-size: 0 !important;
    max-block-size: none !important;
  }
  [data-child-inline-space] > * {
    flex: none !important;
    grid-area: 1 / 1 !important;
    align-self: start !important;
  }
  [data-measure-margin] {
    margin-block-start: attr(data-measure-margin px) !important;
  }
  /* CSS2 §9.5: no line box is beside a float with no height. A handler's own
     measurer can hold a copy of the float. */
  [data-hides-floats] [data-measure-hidden] {
    margin-block-end: attr(data-measure-hidden px) !important;
  }
  /* As the override sheet has it on a continuation. */
  [data-resumed] {
    text-indent: unset !important;
    initial-letter: unset !important;
    counter-increment: unset !important;
    counter-set: unset !important;
  }
  [data-resumed=""]::first-line {
    all: unset !important;
  }
  [data-resumed]::before {
    content: none !important;
  }
  [data-resumed]:is(q:not([data-frag-resolved-before]), [data-frag-resolved-before="quote"])::before {
    all: unset !important;
    position: absolute !important;
    content: no-open-quote !important;
  }
  li[data-resumed] {
    list-style-type: none !important;
    list-style-image: none !important;
  }
  [data-resumed]::first-letter {
    font-size: unset !important;
    font-weight: unset !important;
    font-family: unset !important;
    line-height: unset !important;
    float: unset !important;
    padding: unset !important;
    margin: unset !important;
  }
  /* Chromium balances a multicol container nested in one it has yet to size.
     Only the outermost gets the size: a box as tall inside it would not fit
     under other content and would continue in the next native column. */
  [data-one-column]:has([data-one-column]):not([data-one-column] *) {
    block-size: 1000000px !important;
  }
`);

let hostSheet = null;

/**
 * Hold content in copies of the document's html and body, so that a selector
 * through either one matches it as it does on the finished pages. The
 * innermost element stands for whatever holds a page in body, where
 * `body > *` does not reach the content.
 *
 * @param {Node} content
 * @returns {Element} The innermost element
 */
export function copyAncestors(content) {
	const { ownerDocument } = content;
	const html = ownerDocument.importNode(document.documentElement);
	const body = ownerDocument.importNode(document.body);
	const ancestors = ownerDocument.createElement("page-ancestors");
	html.append(body);
	body.append(ancestors);
	ancestors.append(content);
	return ancestors;
}

/**
 * Off-screen measurement container with Shadow DOM.
 *
 * Injects content and CSS into a shadow root so the host page's styles do
 * not affect measurements. `all: initial` resets inherited properties;
 * body/html rules are reapplied as host overrides. The slot's fallback
 * content stays in the shadow tree and uses the adopted measurement sheets.
 *
 * @element content-measure
 * @returns {ContentMeasureElement} Measurement container element
 */
export class ContentMeasureElement extends HTMLElement {
	#shadow;
	#slot = null;
	#currentInlineSize = undefined;

	constructor() {
		super();
		this.#shadow = this.attachShadow({ mode: "open" });
	}

	connectedCallback() {
		this.setAttribute("role", "none");
		this.#ensureSetup();
	}

	/**
	 * Build the one-time shadow DOM structure (host styles + slot).
	 * Called lazily — safe to invoke before or after connection.
	 */
	#ensureSetup() {
		if (this.#slot) return;
		if (!hostSheet) {
			hostSheet = new CSSStyleSheet();
			hostSheet.replaceSync(MEASURE_HOST_STYLES);
		}
		this.#shadow.adoptedStyleSheets = [hostSheet];
		this.#slot = document.createElement("slot");
		this.#shadow.appendChild(this.#slot);
		this.#syncLangDir();
	}

	/**
	 * Copy `lang` and `dir` onto the slot, which stands in for body. Each
	 * comes from the host's own attribute, or else from the document; `dir`
	 * checks body before the root, as inheritance would.
	 */
	#syncLangDir() {
		if (!this.#slot) return;
		const root = document.documentElement;
		this.#setSlotAttribute("lang", this.getAttribute("lang") || root.lang);
		this.#setSlotAttribute("dir", this.getAttribute("dir") || document.body?.dir || root.dir);
	}

	#setSlotAttribute(name, value) {
		if (value) {
			this.#slot.setAttribute(name, value);
		} else {
			this.#slot.removeAttribute(name);
		}
	}

	/**
	 * Give the host, which stands in for the root, the principal writing
	 * mode. CSS Writing Modes 4 §8 propagates body's `writing-mode` and
	 * `direction` to the root, but body rules reach only the slot, so without
	 * this the host's inline size would land on the wrong physical axis.
	 *
	 * @param {{ writingMode: string, direction: string }} principal - Computed
	 *   values read off the slot
	 * @returns {void}
	 */
	applyPrincipalWritingMode({ writingMode, direction }) {
		this.style.writingMode = writingMode;
		this.style.direction = direction;
	}

	/**
	 * Let the host inherit `writing-mode` and `direction` from its parent
	 * instead of the `all: initial` reset, so the principal writing mode read
	 * off the slot comes from the element the measurer is attached to.
	 *
	 * @returns {void}
	 */
	inheritPrincipalWritingMode() {
		this.style.writingMode = "inherit";
		this.style.direction = "inherit";
	}

	/**
	 * Synchronize this measurement container with a fragmentainer's
	 * constraint space by updating its inline size. The browser lays out at
	 * the new inline size on the next geometry read, so a caller batching
	 * several writes before that read pays for one layout, not one per write.
	 *
	 * No-ops when the inline size hasn't changed.
	 *
	 * @param {ConstraintSpace} constraintSpace
	 * @returns {boolean} whether the inline size changed
	 */
	applyConstraintSpace(constraintSpace) {
		const inlineSize = constraintSpace.availableInlineSize;
		if (this.#currentInlineSize === inlineSize) return false;
		this.#currentInlineSize = inlineSize;
		this.style.inlineSize = constraintSpace.cssInlineSize || `${inlineSize}px`;
		return true;
	}

	/**
	 * Inject a DocumentFragment and adopt CSSStyleSheets for measurement.
	 *
	 * @param {DocumentFragment} fragment — content to inject
	 * @param {CSSStyleSheet[]} [styles] — sheets to adopt for measurement
	 * @returns {Element} the slot element (contentRoot) to wrap with an ElementLayoutNode
	 */
	injectFragment(fragment, styles = []) {
		this.setupEmpty(styles);
		this.#slot.appendChild(fragment);
		return this.#slot;
	}

	/**
	 * Set up stylesheets and clear content — but inject nothing.
	 *
	 * @param {CSSStyleSheet[]} [styles] — sheets to adopt for measurement
	 * @returns {Element} the slot element (contentRoot)
	 */
	setupEmpty(styles = []) {
		this.#ensureSetup();
		this.#slot.innerHTML = "";
		this.#shadow.adoptedStyleSheets = [hostSheet, ...styles];
		this.#shadow.replaceChildren(copyAncestors(this.#slot).getRootNode());
		this.#syncLangDir();
		return this.#slot;
	}

	/**
	 * The slot element inside the shadow root — content container.
	 * Wrap with `new ElementLayoutNode()` to build a layout tree.
	 * @returns {HTMLSlotElement|null}
	 */
	get contentRoot() {
		return this.#slot;
	}

	/**
	 * Get the content styles for composition.
	 * Call after injectFragment() to capture styles.
	 *
	 * @returns {{ sheets: CSSStyleSheet[] }}
	 */
	getContentStyles() {
		return {
			sheets: this.#shadow.adoptedStyleSheets.filter((sheet) => sheet !== hostSheet),
		};
	}
}

defineElement("content-measure", ContentMeasureElement);
