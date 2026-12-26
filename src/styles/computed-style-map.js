/**
 * Polyfill for element.computedStyleMap().
 *
 * Uses native CSS Typed OM when available. The fallback provides the `get()`
 * method the engine uses and returns CSSUnitValue-shaped numeric values.
 *
 * @module
 */

import { UnitValue } from "./css-values.js";

export const HAS_TYPED_OM =
	typeof HTMLElement !== "undefined" &&
	typeof HTMLElement.prototype.computedStyleMap === "function";

/** Whether the native map can be read as it is: its get() throws for an unsupported property. */
const SUPPORTS_ALL =
	HAS_TYPED_OM &&
	["box-decoration-break", "orphans", "widows"].every((name) => window.CSS.supports(name, "initial"));

const SUPPORTED_NAMES = new Map();

/**
 * The name the browser knows a property by: its own, its `-webkit-` alias,
 * or null when it supports neither.
 */
function supportedName(property) {
	let name = SUPPORTED_NAMES.get(property);
	if (name === undefined) {
		name = [property, `-webkit-${property}`].find((n) => window.CSS.supports(n, "initial")) ?? null;
		SUPPORTED_NAMES.set(property, name);
	}
	return name;
}

/**
 * Use the element's native `computedStyleMap()` when available. `get()`
 * returns null for a property the browser does not support.
 * The fallback's `get()` returns a `UnitValue` for numeric values,
 * `{ value }` for other CSS strings and null for missing properties.
 *
 * @param {Element} element - Element whose computed styles are read
 * @returns {{get: Function}} Style map implementing the required `get()` subset
 */
export function computedStyleMap(element) {
	if (!HAS_TYPED_OM) return createFallbackStyleMap(element);
	const map = element.computedStyleMap();
	if (SUPPORTS_ALL) return map;
	return {
		get(property) {
			const name = supportedName(property);
			return name && map.get(name);
		},
	};
}

/** @type {boolean|undefined} */
let exposesPage;

/**
 * Whether computed style reports the `page` property. WebKit parses `page`
 * but gives it no computed value.
 *
 * @returns {boolean}
 */
export function hasComputedPage() {
	exposesPage ??= getComputedStyle(document.documentElement).getPropertyValue("page") !== "";
	return exposesPage;
}

/**
 * Fallback style map over getComputedStyle. Exported for testing.
 *
 * @param {Element} element - Element whose computed styles are read
 * @returns {{get: Function}} Style map implementing the required `get()` subset
 */
export function createFallbackStyleMap(element) {
	const style = getComputedStyle(element);
	return {
		get(property) {
			const raw = style.getPropertyValue(property).trim();
			if (!raw) return null;
			return parseCSSValue(raw);
		},
	};
}

/**
 * Parse a resolved computed style string into a value with the
 * CSSUnitValue shape (.value, .unit, .to()), or a plain keyword
 * object { value } when the input is non-numeric.
 */
function parseCSSValue(raw) {
	if (/^\d+$/.test(raw)) return new UnitValue(parseInt(raw, 10), "number");

	if (raw.endsWith("px")) return new UnitValue(parseFloat(raw), "px");

	if (raw.endsWith("%")) return new UnitValue(parseFloat(raw), "percent");

	const match = raw.match(/^([\d.]+)(\w+)$/);
	if (match) return new UnitValue(parseFloat(match[1]), match[2]);

	return { value: raw };
}
