const ROMAN = [
	["m", 1000], ["cm", 900], ["d", 500], ["cd", 400], ["c", 100], ["xc", 90],
	["l", 50], ["xl", 40], ["x", 10], ["ix", 9], ["v", 5], ["iv", 4], ["i", 1],
];
const LATIN = "abcdefghijklmnopqrstuvwxyz";
const GREEK = "αβγδεζηθικλμνξοπρστυφχψω";

// CSS Counter Styles 3 §3.1.4: bijective numbering in the given digits.
function alphabetic(value, digits) {
	if (value < 1) return null;
	let text = "";
	for (let rest = value; rest > 0; rest = Math.floor((rest - 1) / digits.length)) {
		text = digits[(rest - 1) % digits.length] + text;
	}
	return text;
}

function roman(value) {
	if (value < 1 || value > 3999) return null;
	let text = "";
	let rest = value;
	for (const [symbol, weight] of ROMAN) {
		while (rest >= weight) {
			text += symbol;
			rest -= weight;
		}
	}
	return text;
}

const FORMATS = {
	"none": () => "",
	"decimal": String,
	// CSS Counter Styles 3 §3.6: the minus sign counts towards the padding.
	"decimal-leading-zero": (value) => String(value).padStart(2, "0"),
	"lower-roman": roman,
	"upper-roman": (value) => roman(value)?.toUpperCase(),
	"lower-alpha": (value) => alphabetic(value, LATIN),
	"upper-alpha": (value) => alphabetic(value, LATIN)?.toUpperCase(),
	"lower-greek": (value) => alphabetic(value, GREEK),
	"disc": () => "\u2022",
	"circle": () => "\u25e6",
	"square": () => "\u25a0",
};
FORMATS["lower-latin"] = FORMATS["lower-alpha"];
FORMATS["upper-latin"] = FORMATS["upper-alpha"];

/**
 * Format a counter value in a predefined counter style. A value outside the
 * style's range is written in decimal (CSS Counter Styles 3 §2).
 *
 * @param {number} value
 * @param {string} [style] - Counter style name
 * @returns {string|null} Null for a style not known here
 */
export function formatCounter(value, style = "decimal") {
	const name = style.toLowerCase();
	if (!Object.hasOwn(FORMATS, name)) return null;
	return FORMATS[name](value) ?? String(value);
}

const STRING = "\"(?:\\\\[^]|[^\"\\\\])*\"|'(?:\\\\[^]|[^'\\\\])*'";
const ITEM_RE = new RegExp(
	`\\s*(?:(?<string>${STRING})|` +
		`counter\\(\\s*(?<name>[^\\s,()]+)\\s*(?:,\\s*(?<style>${STRING}|[\\w-]+)\\s*)?\\)|` +
		`counters\\(\\s*(?<names>[^\\s,()]+)\\s*,\\s*(?<separator>${STRING})\\s*(?:,\\s*(?<nestedStyle>${STRING}|[\\w-]+)\\s*)?\\))`,
	"iy",
);

// CSS Syntax 3 §4.3.7: an escaped newline is dropped, and a hex escape takes
// one white space after it.
function unquote(string) {
	return string.slice(1, -1).replace(/\\(?:([0-9a-fA-F]{1,6})\s?|(\n)|([^]))/g, (match, hex, newline, literal) => {
		if (hex) return String.fromCodePoint(parseInt(hex, 16) || 0xfffd);
		return newline ? "" : literal;
	});
}

function formatWith(value, style, authorStyles) {
	if (style && authorStyles?.has(style.toLowerCase())) return null;
	return style && /^["']/.test(style) ? unquote(style) : formatCounter(value, style);
}

/**
 * The text a computed `content` value generates from strings and counters.
 *
 * @param {string} content - Computed `content`
 * @param {(name: string) => readonly number[]|null} stackOf - A counter's
 *   values, outermost first, or null when they are not known
 * @param {Set<string>} [authorStyles] - Lowercase names of the counter
 *   styles the author defines, which can replace a predefined one
 * @returns {string|null} Null when the value has anything else in it: an
 *   image, a quote, alternative text, an unknown counter or counter style
 */
export function generatedText(content, stackOf, authorStyles) {
	const parts = [];
	const source = content.trim();
	ITEM_RE.lastIndex = 0;
	while (ITEM_RE.lastIndex < source.length) {
		const item = ITEM_RE.exec(source)?.groups;
		if (!item) return null;
		if (item.string !== undefined) {
			parts.push(unquote(item.string));
			continue;
		}
		const stack = stackOf(item.name ?? item.names);
		if (!stack) return null;
		// CSS Lists 3 §4.4: a counter that does not exist reads as 0.
		const values = stack.length > 0 ? stack : [0];
		const shown = item.name === undefined ? values : values.slice(-1);
		const texts = shown.map((value) => formatWith(value, item.style ?? item.nestedStyle, authorStyles));
		if (texts.includes(null)) return null;
		parts.push(texts.join(item.separator ? unquote(item.separator) : ""));
	}
	return parts.length > 0 ? parts.join("") : null;
}
