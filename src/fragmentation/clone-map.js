import { FragmentNames } from "./split-elements.js";

/**
 * Per-flow map from composed clone elements back to their source
 * elements. Populated during Fragment composition; read by handlers
 * that need to resolve output DOM to input DOM.
 *
 * @returns {CloneMap} Empty per-flow clone map
 */
export class CloneMap {
	#map = new WeakMap();

	/** Ids of the fragments composed in this flow. */
	names = new FragmentNames();

	/**
	 * Split boxes built for the current page, which are joined once it is built.
	 *
	 * @type {import("./split-elements.js").SplitFragment[]}
	 */
	splits = [];

	/**
	 * @param {Element} clone
	 * @param {Element} source
	 */
	track(clone, source) {
		this.#map.set(clone, source);
	}

	/**
	 * Register a deep clone and all its descendants, pairing children
	 * positionally with the source's children.
	 * @param {Element} clone
	 * @param {Element} source
	 */
	trackDeep(clone, source) {
		this.track(clone, source);
		const sourceChildren = source.children;
		const cloneChildren = clone.children;
		for (let i = 0; i < sourceChildren.length && i < cloneChildren.length; i++) {
			this.trackDeep(cloneChildren[i], sourceChildren[i]);
		}
	}

	/**
	 * @param {Element} clone
	 * @returns {Element|undefined} Source element for a registered clone.
	 */
	get(clone) {
		return this.#map.get(clone);
	}

	clear() {
		this.#map = new WeakMap();
	}
}
