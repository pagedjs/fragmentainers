import { CloneMap } from "./clone-map.js";
import { hideRepeated, joinSplits, numberIds } from "./split-elements.js";
import { removeTypedAttribute, setTypedAttribute } from "../styles/typed-attr.js";

/**
 * Compact, serializable record of a `CompositionNode`, with source references
 * replaced by document-order IDs and default fields omitted.
 *
 * @typedef {object} CompositionNodeRecord
 * @property {number} [source]
 * @property {string} [tag]
 * @property {CompositionNodeRecord[]} [childFragments]
 * @property {string} [text]
 * @property {number} [start]
 * @property {number} [end]
 * @property {string} [hyphen]
 * @property {boolean} [deep]
 * @property {Record<string, string>} [attributes]
 * @property {Record<string, string|number>} [typed]
 * @property {string} [counterReset]
 * @property {number} [idNumber]
 * @property {number} [repeatNumber]
 * @property {{ number: number, next: number|null }} [split]
 * @property {number} [blockSize]
 * @property {number} [inlineSize]
 * @property {[number, string][]} [pseudoTexts]
 */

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
	 * Produce a compact, serializable plain-object record with source nodes
	 * replaced by document-order IDs. Does not mutate this tree.
	 *
	 * @param {(node: Node) => number} id
	 * @returns {CompositionNodeRecord}
	 */
	toRecord(id) {
		const record = {};
		if (this.source !== null) record.source = id(this.source);
		if (this.tag !== null) record.tag = this.tag;
		if (this.childFragments.length > 0) {
			record.childFragments = this.childFragments.map((child) => child.toRecord(id));
		}
		if (this.text !== null) record.text = this.text;
		if (this.start !== null) record.start = this.start;
		if (this.end !== null) record.end = this.end;
		if (this.hyphen !== null) record.hyphen = this.hyphen;
		if (this.deep) record.deep = true;
		if (this.attributes !== null) record.attributes = { ...this.attributes };
		if (this.typed !== null) record.typed = { ...this.typed };
		if (this.counterReset !== null) record.counterReset = this.counterReset;
		if (this.idNumber !== null) record.idNumber = this.idNumber;
		if (this.repeatNumber !== null) record.repeatNumber = this.repeatNumber;
		if (this.split !== null) record.split = { ...this.split };
		if (this.blockSize !== 0) record.blockSize = this.blockSize;
		if (this.inlineSize !== 0) record.inlineSize = this.inlineSize;
		if (this.pseudoTexts?.size > 0) {
			record.pseudoTexts = Array.from(this.pseudoTexts, ([source, text]) => [id(source), text]);
		}
		return record;
	}

	/**
	 * Restore a CompositionNode tree bound to local source nodes.
	 *
	 * @param {CompositionNodeRecord} record - Serialized record with an index for every source
	 * @param {Node[]} sources
	 * @returns {CompositionNode}
	 */
	static from(record, sources) {
		const node = Object.assign(new CompositionNode(), record);
		if (record.source != null) node.source = sources[record.source];
		if (record.attributes) node.attributes = { ...record.attributes };
		if (record.typed) node.typed = { ...record.typed };
		if (record.split) node.split = { ...record.split };
		if (record.pseudoTexts) {
			node.pseudoTexts = new Map(record.pseudoTexts.map(([id, text]) => [sources[id], text]));
		}
		node.childFragments = record.childFragments
			? record.childFragments.map((child) => CompositionNode.from(child, sources))
			: [];
		return node;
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

/**
 * Clone a source element without measurement attributes or counter markers.
 *
 * @param {Element} element
 * @param {boolean} isDeep
 * @returns {Element}
 */
export function cloneSource(element, isDeep) {
	const clone = cloneWithCanvases(element, isDeep);
	stripMeasureAttributes(clone);
	if (isDeep) {
		for (const el of clone.querySelectorAll(
			"[data-measure-margin], [data-resumed], [data-one-column], [data-column-spanner], [data-spanner-inline-size]",
		)) {
			stripMeasureAttributes(el);
		}
		for (const marker of clone.querySelectorAll("[data-counter-marker]")) marker.remove();
	}
	return clone;
}

function stripMeasureAttributes(el) {
	removeTypedAttribute(el, "data-measure-margin");
	removeTypedAttribute(el, "data-spanner-inline-size");
	el.removeAttribute("data-resumed");
	el.removeAttribute("data-one-column");
	el.removeAttribute("data-column-spanner");
}
