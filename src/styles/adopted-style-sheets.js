/**
 * Keep constructed sheets adopted until the last flow or compositor releases
 * them. Sheets already adopted by the caller remain under its control.
 *
 * @returns {AdoptedStyleSheets} Sheets held by one flow or compositor
 */
export class AdoptedStyleSheets {
	static #users = new WeakMap();
	#held = new Set();

	/**
	 * @param {Iterable<CSSStyleSheet|CSSRule>} styles
	 * @returns {void}
	 */
	adopt(styles) {
		for (const style of styles) {
			const sheet = style instanceof CSSRule ? style.parentStyleSheet : style;
			if (!(sheet instanceof CSSStyleSheet) || sheet.ownerNode || this.#held.has(sheet)) continue;
			const users = AdoptedStyleSheets.#users.get(sheet) ?? 0;
			if (!users && document.adoptedStyleSheets.includes(sheet)) continue;
			if (!users) document.adoptedStyleSheets.push(sheet);
			AdoptedStyleSheets.#users.set(sheet, users + 1);
			this.#held.add(sheet);
		}
	}

	release() {
		for (const sheet of this.#held) {
			const users = AdoptedStyleSheets.#users.get(sheet) - 1;
			if (users) {
				AdoptedStyleSheets.#users.set(sheet, users);
				continue;
			}
			AdoptedStyleSheets.#users.delete(sheet);
			const index = document.adoptedStyleSheets.indexOf(sheet);
			if (index !== -1) document.adoptedStyleSheets.splice(index, 1);
		}
		this.#held.clear();
	}
}
