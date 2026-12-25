const TYPED_ATTR = /attr\((data-[\w-]+) (px|type\([^)]*\))(?:, 0px)?\)/g;

/** WebKit has no typed `attr()` (CSS Values 5 §7.7). */
const isSupported =
	typeof window === "undefined" || window.CSS.supports("width", "attr(data-size px)");

/**
 * Where typed `attr()` is not supported, have a style sheet read the custom
 * properties `setTypedAttribute` writes in its place. They are registered as
 * not inherited, as an attribute is not.
 *
 * @param {string} cssText - Style sheet text whose `attr()` fallbacks are all `0px`
 * @returns {string}
 */
export function resolveTypedAttrs(cssText) {
	if (isSupported) return cssText;
	return cssText.replace(TYPED_ATTR, (match, name, type) => {
		try {
			window.CSS.registerProperty({ name: `--${name}`, syntax: "*", inherits: false });
		} catch {
			// Already registered: a property can be registered once per document.
		}
		if (type !== "px") return `var(--${name})`;
		return `calc(var(--${name}${match.endsWith(", 0px)") ? ", 0" : ""}) * 1px)`;
	});
}

/**
 * Set an attribute that a style sheet reads with typed `attr()`.
 *
 * @param {HTMLElement} element
 * @param {string} name
 * @param {string|number} value - Lengths are unitless CSS pixels
 * @returns {void}
 */
export function setTypedAttribute(element, name, value) {
	element.setAttribute(name, value);
	if (!isSupported) element.style.setProperty(`--${name}`, value);
}

/**
 * Remove an attribute set with `setTypedAttribute`.
 *
 * @param {HTMLElement} element
 * @param {string} name
 * @returns {void}
 */
export function removeTypedAttribute(element, name) {
	element.removeAttribute(name);
	if (!isSupported) element.style.removeProperty(`--${name}`);
}
