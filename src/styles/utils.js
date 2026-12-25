/**
 * Build a CSS rule string from a selector and a style declaration.
 *
 * @param {string} selector
 * @param {CSSStyleDeclaration} style
 * @param {function} [filter] — optional predicate on property name
 * @returns {string|null} rule text, or null if no properties pass the filter
 */
export function buildRule(selector, style, filter) {
	const declarations = new Set();
	for (let i = 0; i < style.length; i++) {
		if (filter && !filter(style[i])) continue;
		const prop = declaredName(style, style[i]);
		const pri = style.getPropertyPriority(prop);
		declarations.add(`${prop}: ${style.getPropertyValue(prop)}${pri ? " !important" : ""}`);
	}
	if (!declarations.size) return null;
	return `${selector} { ${[...declarations].join("; ")}; }`;
}

// CSSOM: the longhands of a shorthand that contains `var()` serialize as "",
// so the shorthand is copied.
function declaredName(style, longhand) {
	let name = longhand;
	while (name && !style.getPropertyValue(name)) name = name.slice(0, Math.max(name.lastIndexOf("-"), 0));
	return name || longhand;
}
