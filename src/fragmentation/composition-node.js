import { CloneMap } from "./clone-map.js";
import { hideRepeated, joinSplits, numberIds } from "./split-elements.js";
import { removeTypedAttribute, setTypedAttribute } from "../styles/typed-attr.js";

/**
 * A box, text range or generated wrapper with its split and sizing decisions
 * resolved. A root without a source or tag builds a DocumentFragment.
 *
 * @returns {CompositionNode} Content node for composition
 */
export class CompositionNode {
	/**
	 * @param {Node|null} [source] - Source node
	 * @param {string|null} [tag] - Element name of a generated wrapper
	 */
	constructor(source = null, tag = null) {
		/**
		 * The node to clone or take text from.
		 * @type {Node|null}
		 */
		this.source = source;
		this.tag = tag;
		/** @type {CompositionNode[]} */
		this.childFragments = [];
		/**
		 * Text whose source node no longer holds it.
		 * @type {string|null}
		 */
		this.text = null;
		/**
		 * Text only: where the visible range starts in the source's data.
		 * @type {number|null}
		 */
		this.start = null;
		/**
		 * Text only: where the visible range ends in the source's data.
		 * @type {number|null}
		 */
		this.end = null;
		/**
		 * Text only: glyph added after a hyphenated break.
		 * @type {string|null}
		 */
		this.hyphen = null;
		/** Whether the clone takes the whole subtree of its source. */
		this.deep = false;
		/** @type {Record<string, string>|null} */
		this.attributes = null;
		/**
		 * Typed attributes set on the clone, which the override sheet reads with `attr()`.
		 * @type {Record<string, string|number>|null}
		 */
		this.typed = null;
		/**
		 * `counter-reset` that restores the counters in scope where the box continues.
		 * @type {string|null}
		 */
		this.counterReset = null;
		/**
		 * Fragment number added to the ids in a clone that shows its source's content again.
		 * @type {number|null}
		 */
		this.idNumber = null;
		/**
		 * Repeated box only: which showing of its content this is, counted from 1.
		 * @type {number|null}
		 */
		this.repeatNumber = null;
		/**
		 * Split box only: its fragment number and that of its next fragment.
		 * @type {{ number: number, next: number|null }|null}
		 */
		this.split = null;
		/** Root only: block size layout gave the content, in CSS pixels. */
		this.blockSize = 0;
		/** Root only: inline size layout gave the content, in CSS pixels. */
		this.inlineSize = 0;
		/**
		 * Root only: text layout resolved for materialized pseudos, by source pseudo.
		 * @type {Map<Element, string>|null}
		 */
		this.pseudoTexts = null;
	}

	append(child) {
		this.childFragments.push(child);
	}

	setAttribute(name, value) {
		(this.attributes ??= {})[name] = value;
	}

	setTyped(name, value) {
		(this.typed ??= {})[name] = value;
	}

	/** A space or soft hyphen at a break belongs to the source, outside the visible range. */
	finishText(trim, hyphen) {
		if (this.text !== null) {
			if (trim) this.text = this.text.replace(/ $/, "");
			if (hyphen) this.text = this.text.replace(/\u00ad$/, "") + hyphen;
			return;
		}
		const text = this.source.data;
		if (trim && text[this.end - 1] === " ") this.end--;
		if (hyphen) {
			if (this.end > this.start && text[this.end - 1] === "\u00ad") this.end--;
			this.hyphen = hyphen;
		}
	}

	/**
	 * Build this fragment tree into a DocumentFragment.
	 *
	 * @param {CloneMap} [cloneMap] - Shared by the fragmentainers of one flow
	 * @returns {DocumentFragment}
	 */
	build(cloneMap = new CloneMap()) {
		const content = document.createDocumentFragment();
		for (const child of this.childFragments) content.appendChild(child.#buildNode(cloneMap));
		joinSplits(cloneMap);
		writePseudoTexts(content, this.pseudoTexts, cloneMap);
		return content;
	}

	#buildNode(cloneMap) {
		if (this.text !== null) return document.createTextNode(this.text);
		const source = this.source;
		if (this.start !== null) return document.createTextNode(source.data.slice(this.start, this.end) + (this.hyphen ?? ""));
		const el = source ? cloneSource(source, this.deep) : document.createElement(this.tag);
		if (source) {
			if (this.deep) cloneMap.trackDeep(el, source);
			else cloneMap.track(el, source);
		}
		if (this.attributes) {
			for (const [name, value] of Object.entries(this.attributes)) el.setAttribute(name, value);
		}
		if (this.typed) {
			for (const [name, value] of Object.entries(this.typed)) setTypedAttribute(el, name, value);
		}
		for (const child of this.childFragments) el.appendChild(child.#buildNode(cloneMap));
		if (this.counterReset) el.style.setProperty("counter-reset", this.counterReset, "important");
		if (this.idNumber) numberIds(el, this.idNumber);
		if (this.repeatNumber) hideRepeated(el, this.repeatNumber);
		if (this.split) cloneMap.splits.push({ el, source, ...this.split });
		return el;
	}
}

/**
 * Write the text layout resolved for materialized pseudos into their clones.
 * Chromium leaves the text of a native pseudo out of a tagged PDF.
 *
 * @param {Element|DocumentFragment} content - Composed content
 * @param {Map<Element, string>|null} texts - Text by source pseudo element
 * @param {CloneMap} cloneMap
 * @returns {void}
 */
export function writePseudoTexts(content, texts, cloneMap) {
	if (!texts?.size) return;
	for (const clone of content.querySelectorAll("frag-pseudo")) {
		const text = texts.get(cloneMap.get(clone));
		if (text === undefined || clone.textContent === text) continue;
		clone.textContent = text;
		clone.setAttribute("data-frag-text", "");
	}
}

/**
 * Clone an element along with what is drawn on its canvases. HTML §4.12.5:
 * cloning a canvas copies its attributes and not its bitmap.
 *
 * @param {Element} element
 * @param {boolean} isDeep
 * @returns {Element}
 */
export function cloneWithCanvases(element, isDeep) {
	const clone = element.cloneNode(isDeep);
	if (!isDeep && clone.localName !== "canvas") return clone;
	const findCanvases = (root) => (root.localName === "canvas" ? [root] : root.querySelectorAll("canvas"));
	const canvases = findCanvases(clone);
	if (canvases.length === 0) return clone;
	const sources = findCanvases(element);
	canvases.forEach((canvas, i) => {
		// drawImage throws for a source with no width or height.
		if (canvas.width && canvas.height) canvas.getContext("2d").drawImage(sources[i], 0, 0);
	});
	return clone;
}

/** Clone a source element without measurement attributes or counter markers. */
function cloneSource(element, isDeep) {
	const clone = cloneWithCanvases(element, isDeep);
	removeTypedAttribute(clone, "data-measure-margin");
	clone.removeAttribute("data-resumed");
	if (isDeep) {
		for (const el of clone.querySelectorAll("[data-measure-margin], [data-resumed]")) {
			removeTypedAttribute(el, "data-measure-margin");
			el.removeAttribute("data-resumed");
		}
		for (const marker of clone.querySelectorAll("[data-counter-marker]")) marker.remove();
	}
	return clone;
}
