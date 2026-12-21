/**
 * CSS-wide keywords for readers that cascade declared values by hand.
 *
 * `getComputedStyle` resolves these itself; a reader that matches rules
 * against content held off the document sees them as written, and has to
 * give them their meaning before the value is used (CSS Cascade 5 §7.3).
 *
 * @module
 */

/**
 * Name of the cascade layer a rule sits in, from the preambles of its
 * grouping rules. Nested layers join with a dot, so `@layer a { @layer b }`
 * and `@layer a.b` name the same layer (CSS Cascade 5 §6.4).
 *
 * Anonymous layers share one name: a preamble carries no identity to tell
 * two `@layer { }` blocks apart.
 *
 * @param {string[]} [wrappers] - Grouping-rule preambles, outermost first
 * @returns {string|null} Null for an unlayered rule
 */
export function layerOf(wrappers = []) {
	const names = [];
	for (const wrapper of wrappers) {
		const match = /^@layer\b(.*)$/s.exec(wrapper.trim());
		if (match) names.push(match[1].trim());
	}
	return names.length > 0 ? names.join(".") : null;
}

/**
 * Layer identity of the style attribute, which `revert-layer` rolls back on
 * its own (CSS Cascade 5 §7.3.5).
 */
export const STYLE_ATTRIBUTE = Symbol("style-attribute");

/**
 * @typedef {object} Declaration
 * @property {string} value - Declared value, as serialized by CSSOM
 * @property {unknown} layer - Identity of the declaration's cascade layer:
 *   `layerOf()` for a rule, any other distinct value for the style attribute
 * @property {number} [rank] - Position of that layer in the layer order of
 *   normal declarations, lowest first (CSS Cascade 5 §6.4.3). A reader that
 *   knows the order sets it on every declaration
 * @property {boolean} [uncertain] - Whether the reader cannot tell what the
 *   declaration contributes: its rule may not apply, or its value is only
 *   known once computed
 */

/**
 * The value one property takes from its author declarations, with CSS-wide
 * keywords given their meaning (CSS Cascade 5 §7.3).
 *
 * Only the author origin is read, so `revert` leaves the UA value.
 * `revert-layer` drops every declaration of its own layer and the cascade
 * resumes below them (§7.3.5). Below is by layer, whatever the importance:
 * with ranks, an `!important` `revert-layer` also passes over the normal
 * declarations of higher layers that it outranks.
 *
 * @param {Declaration[]} declarations - The property's declarations that
 *   apply to one element, in ascending cascade order (the winner last)
 * @param {object} defaults
 * @param {string|null} defaults.initial - The property's initial value
 * @param {boolean} [defaults.inherited=false] - Whether the property inherits
 * @param {string|null} [defaults.parent] - The parent's computed value;
 *   defaults to the initial value
 * @param {string|null} [defaults.ua] - The value the UA stylesheet gives the
 *   element; defaults to the initial value
 * @param {string|null} [defaults.unresolved=null] - The result when an
 *   uncertain declaration would win
 * @returns {string|null}
 */
export function cascadedValue(
	declarations,
	{ initial, inherited = false, parent = initial, ua = initial, unresolved = null },
) {
	const revertedLayers = new Set();
	let ceiling = null;
	for (let i = declarations.length - 1; i >= 0; i--) {
		const { value, layer, rank, uncertain } = declarations[i];
		if (revertedLayers.has(layer)) continue;
		if (ceiling !== null && rank >= ceiling) continue;
		// Whichever way it goes, the winner is this declaration or one below it.
		if (uncertain) return unresolved;
		switch (value.trim().toLowerCase()) {
			case "initial":
				return initial;
			case "inherit":
				return parent;
			case "unset":
				return inherited ? parent : initial;
			case "revert":
				return ua;
			case "revert-layer":
				revertedLayers.add(layer);
				if (rank !== undefined) ceiling = rank;
				break;
			default:
				return value;
		}
	}
	return ua;
}
