/** Separates an author's id from the number of the fragment that carries it. */
export const FRAGMENT_SEPARATOR = "~";

// The CSSOM serializes an identifier with a space after every hex escape, and
// an attribute's value as a double-quoted string.
const NAME = "(?:[\\w-]|[^\\x00-\\x7f]|\\\\[0-9a-f]{1,6} |\\\\[^])+";
const STRING = '(?:\\\\[^]|[^"\\\\])*';
// A `#` in a string or an escape is not an id, and an id already rewritten is
// kept.
const ID_RE = new RegExp(
	`"${STRING}"|\\\\[^]|:is\\(#${NAME}, \\[id\\^="${STRING}${FRAGMENT_SEPARATOR}"\\]\\)|#(${NAME})`,
	"gi",
);

/**
 * Rewrite a selector so that `#x` also matches the later fragments of the
 * element with that id, whose ids are `x~2`, `x~3` and so on. Specificity is
 * unchanged, and a selector that is already rewritten stays as it is.
 *
 * @param {string} selectorText - A selector as the CSSOM serializes it
 * @returns {string}
 */
export function matchFragmentIds(selectorText) {
	return selectorText.replace(ID_RE, (match, name) =>
		name ? `:is(${match}, [id^=${name}\\${FRAGMENT_SEPARATOR}])` : match,
	);
}
