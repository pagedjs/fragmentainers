/**
 * DOM attribute markers that let features cooperate with the engine
 * without calling into each other. Any code that can touch the content
 * before layout (a LayoutHandler's prepareContent(), or the caller
 * before constructing a Fragmenter) can set them.
 *
 * - data-frag-persistent: a top-level element that must be present in
 *   every measurement segment. The value names the owner that set it.
 * - data-frag-native-pseudo-{before,after}: leave this element's native
 *   ::before/::after alone; the PseudoElements handler will not
 *   materialize it as a <frag-pseudo>.
 */

const PERSISTENT_ATTR = "data-frag-persistent";
const NATIVE_PSEUDO_PREFIX = "data-frag-native-pseudo-";

/**
 * Mark an element as present in every measurement segment.
 *
 * @param {Element} element
 * @param {string} [owner=""] — identifies who set the marker
 * @returns {void}
 */
export function markPersistent(element, owner = "") {
	element.setAttribute(PERSISTENT_ATTR, owner);
}

/**
 * Check whether an element persists across measurement segments.
 *
 * @param {Element} element
 * @returns {boolean}
 */
export function isPersistent(element) {
	return element.hasAttribute(PERSISTENT_ATTR);
}

/**
 * Preserve one native pseudo instead of materializing it.
 *
 * @param {Element} element
 * @param {"before"|"after"} pseudo
 * @returns {void}
 */
export function markNativePseudo(element, pseudo) {
	element.setAttribute(`${NATIVE_PSEUDO_PREFIX}${pseudo}`, "");
}

/**
 * Check whether one pseudo is marked for native rendering.
 *
 * @param {Element} element
 * @param {"before"|"after"} pseudo
 * @returns {boolean}
 */
export function hasNativePseudo(element, pseudo) {
	return element.hasAttribute(`${NATIVE_PSEUDO_PREFIX}${pseudo}`);
}
