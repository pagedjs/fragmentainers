import { CloneMap } from "./clone-map.js";
import { Fragmentainer, resolveFlowDelegate } from "./fragmentainer.js";
import { HandlerList } from "../handlers/handler-list.js";
import { StyleResolver } from "../measurement/passes/style-resolver.js";
import { AdoptedStyleSheets } from "../styles/adopted-style-sheets.js";
import { walkSheets } from "../styles/walk-rules.js";
import "../components/fragment-container.js";

/** @import { FragmentainerRecord } from "./fragmentainer.js" */

/**
 * The fragmentainers of a flow and the data they share, returned
 * by `FragmentedFlow.toJSON()` or parsed from JSON.
 *
 * @typedef {object} FragmentTree
 * @property {number} sourceSignature - Hash of the indexed source nodes
 * @property {(string|null)[]} handlers - Explicit transfer identifiers by slot
 * @property {{ host: number, attributes: [string, string][], text: string, resolved: string|null }[]} pseudos -
 *   Materialized pseudos by the index of their host. Their nodes follow the authored nodes in the index.
 * @property {{ tag: string, attributes: [string, string][], text: string }[]} generated -
 *   Elements that layout made for boxes without a source. They follow the pseudos in the index.
 * @property {[number, string][]} refs - `data-ref` values by element index
 * @property {FragmentainerRecord[]} fragmentainers
 * @property {[string, string][]} liveProperties
 * @property {string} cssText - UA layer and composite rules
 */

/**
 * The nodes a fragment tree indexes, in document order. Materialized pseudos are
 * left out.
 *
 * @param {(DocumentFragment|Element)[]} roots
 * @returns {Node[]}
 */
export function sourceNodes(roots) {
	const nodes = [];
	const visit = (node) => {
		if (node.localName === "frag-pseudo") return;
		nodes.push(node);
		for (const child of node.childNodes) visit(child);
	};
	for (const root of roots) {
		if (root.nodeType === Node.ELEMENT_NODE) visit(root);
		else for (const child of root.childNodes) visit(child);
	}
	return nodes;
}

/**
 * Hash the structure, element names, IDs and character data of indexed nodes, which a
 * fragment tree and the source it is composed against have to share.
 *
 * @param {Node[]} nodes
 * @returns {number}
 */
export function sourceSignature(nodes) {
	let hash = nodes.length;
	for (const node of nodes) {
		const value = node.localName ? `${node.localName}#${node.id}` : node.data ?? "";
		let children = 0;
		for (let child = node.firstChild; child; child = child.nextSibling) {
			if (child.localName !== "frag-pseudo") children++;
		}
		const key = `${node.nodeType}:${children}:${value.length}:${value}`;
		for (let i = 0; i < key.length; i++) hash = (Math.imul(hash, 31) + key.charCodeAt(i)) | 0;
	}
	return hash;
}

// Only clones receive preparation attributes. A deep copy also needs any
// materialized pseudos that were removed from its source on teardown.
class PreparedClones extends CloneMap {
	refs = new Map();
	pseudos = new Map();

	track(clone, source) {
		super.track(clone, source);
		if (this.refs.has(source)) clone.setAttribute("data-ref", this.refs.get(source));
		const pseudos = this.pseudos.get(source);
		if (!pseudos) return;
		for (const { pseudo, resolved } of pseudos) {
			if (resolved !== null) clone.setAttribute(`data-frag-resolved-${pseudo.dataset.pseudo}`, resolved);
		}
	}

	trackDeep(clone, source) {
		super.trackDeep(clone, source);
		const pseudos = this.pseudos.get(source);
		if (!pseudos) return;
		for (const child of [...clone.children]) {
			if (child.localName === "frag-pseudo") child.remove();
		}
		for (const { pseudo } of pseudos) {
			const copy = pseudo.cloneNode(true);
			this.trackDeep(copy, pseudo);
			if (pseudo.dataset.pseudo === "before") clone.prepend(copy);
			else clone.append(copy);
		}
	}
}

// The receiving window may register the same classes in a different order.
function compositionHandlers(ids, overrides) {
	if (Array.isArray(overrides)) {
		if (overrides.length !== ids.length) throw new Error("Expected one delegate slot per handler");
		return overrides;
	}
	const entries = new Map(Object.entries(overrides));
	for (const id of entries.keys()) {
		if (!ids.includes(id)) throw new Error(`The fragment tree has no handler named ${id}`);
	}
	for (const entry of HandlerList.global) {
		const Cls = typeof entry === "function" ? entry : entry.constructor;
		const id = Cls.transferId;
		if (!id || !ids.includes(id) || Object.hasOwn(overrides, id)) continue;
		if (entries.has(id)) throw new Error(`Multiple handlers registered for ${id}`);
		entries.set(id, Cls);
	}
	return ids.map((id) => entries.get(id) ?? null);
}

/**
 * Compose individual fragmentainers of a transferred fragment tree against the matching
 * source DOM, in any order.
 *
 * @returns {Compositor} Fragment tree compositor
 */
export class Compositor {
	#sources;
	#fragmentainers;
	#styles = new StyleResolver();
	#adoptedSheets = new AdoptedStyleSheets();
	#liveProperties;
	/** @type {Array<object|null>} Render hooks in the order recorded during layout. */
	#handlers = [];
	#ownedHandlers = [];
	/** Look up the instance of an exact handler class, as on Fragmenter. */
	handlers = {
		get: (Cls) => this.#handlers.find((handler) => handler?.constructor === Cls) ?? null,
	};
	cloneMap = new PreparedClones();

	/**
	 * @param {Element|DocumentFragment} content - Original source or an identical copy
	 * @param {FragmentTree} tree - Result of FragmentedFlow.toJSON()
	 * @param {object} options
	 * @param {CSSStyleSheet|CSSStyleSheet[]} options.styles - Author sheets used during layout
	 * @param {Element[]} [options.additionalSources] - Detached roots in the order passed to `flow.toJSON()`
	 * @param {Record<string, object|null>|(object|null)[]} [options.handlers] - Overrides by transfer ID or in tree order
	 */
	constructor(content, tree, { styles, handlers = {}, additionalSources = [] } = {}) {
		if (!styles) throw new Error("Composition needs the styles used during layout");
		this.#sources = sourceNodes([content, ...additionalSources]);
		if (sourceSignature(this.#sources) !== tree.sourceSignature) {
			throw new Error("Composition source does not match the fragment tree");
		}
		this.#fragmentainers = [...tree.fragmentainers];
		this.#liveProperties = tree.liveProperties;
		const addElement = (tag, { attributes, text }) => {
			const element = document.createElement(tag);
			for (const [name, value] of attributes) element.setAttribute(name, value);
			element.textContent = text;
			this.#sources.push(element);
			if (element.firstChild) this.#sources.push(element.firstChild);
			return element;
		};
		const pseudos = tree.pseudos.map((record) => ({ ...record, pseudo: addElement("frag-pseudo", record) }));
		for (const record of tree.generated) addElement(record.tag, record);
		for (const [id, ref] of tree.refs) this.cloneMap.refs.set(this.#sources[id], ref);
		for (const { host, pseudo, resolved } of pseudos) {
			const source = this.#sources[host];
			const list = this.cloneMap.pseudos.get(source) ?? [];
			list.push({ pseudo, resolved });
			this.cloneMap.pseudos.set(source, list);
		}

		const sheets = Array.isArray(styles) ? styles : [styles];
		try {
			walkSheets(sheets, (rule) => {
				if (rule.selectorText !== undefined) this.#styles.matchRule({ rule });
			});
			this.#styles.rewriteSelectors();
			const composite = new CSSStyleSheet();
			composite.replaceSync(tree.cssText);
			this.#resolveHandlers(tree.handlers, handlers);
			this.#adoptedSheets.adopt([...sheets, composite]);
		} catch (error) {
			this.destroy();
			throw error;
		}
	}

	#resolveHandlers(ids, overrides) {
		this.#handlers = compositionHandlers(ids, overrides).map((handler) => {
			if (typeof handler !== "function") return handler ?? null;
			const instance = new handler();
			this.#ownedHandlers.push(instance);
			return instance;
		});
		for (const fragmentainer of this.#fragmentainers) {
			for (const { slot } of fragmentainer.flowFragments ?? []) {
				if (!resolveFlowDelegate(this.#handlers[slot])) {
					throw new Error(`Missing compose() for the parallel flow of ${ids[slot] ?? slot}`);
				}
			}
		}
	}

	/** @returns {number} Number of fragmentainers in the fragment tree. */
	get length() {
		return this.#fragmentainers.length;
	}

	/** @returns {FragmentainerRecord[]} Records in fragmentainer order. */
	get fragmentainers() {
		return [...this.#fragmentainers];
	}

	*[Symbol.iterator]() {
		for (let i = 0; i < this.#fragmentainers.length; i++) yield this.compose(i);
	}

	/**
	 * Compose one fragmentainer from the fragment tree.
	 *
	 * @param {number|FragmentainerRecord} fragmentainer - Zero-based position or a record from this fragment tree
	 * @returns {Element} A new fragment-container
	 */
	compose(fragmentainer) {
		if (!this.#sources) throw new Error("Cannot compose after destroy()");
		const record = typeof fragmentainer === "number" ? this.#fragmentainers[fragmentainer] : fragmentainer;
		if (!record || (typeof fragmentainer !== "number" && !this.#fragmentainers.includes(record))) {
			throw new RangeError(
				typeof fragmentainer === "number"
					? `Fragmentainer index ${fragmentainer} is out of range`
					: "Fragmentainer record does not belong to this fragment tree",
			);
		}
		return Fragmentainer.from(record, this.#sources).compose(this.cloneMap, {
			handlers: this.#handlers,
			liveProperties: this.#liveProperties,
		});
	}

	/** Release stylesheets, the source index and handlers created by this compositor. */
	destroy() {
		this.#styles.destroy();
		this.#adoptedSheets.release();
		this.#sources = null;
		this.#fragmentainers = [];
		this.#handlers = [];
		for (const handler of this.#ownedHandlers) handler.destroy?.();
		this.#ownedHandlers = [];
		this.#liveProperties = null;
		this.cloneMap.clear();
		this.cloneMap.refs.clear();
		this.cloneMap.pseudos.clear();
	}
}
