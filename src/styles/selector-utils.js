// CSS Syntax 3 §4.2: white space is space, tab and newline (LF, CR and FF
// before preprocessing).
function isWhitespace(ch) {
	return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

export const STRUCTURAL_PSEUDO_RE =
	/:(nth-child|nth-of-type|nth-last-child|nth-last-of-type|first-child|last-child|first-of-type|last-of-type|only-child|only-of-type)\b(\([^)]*\))?/g;

/**
 * Split a selector list on top-level commas, honoring `()`/`[]`/string depth.
 *
 * @param {string} selectorText
 * @returns {string[]}
 */
export function splitSelectorList(selectorText) {
	const results = [];
	let depth = 0;
	let bracket = 0;
	let inString = null;
	let start = 0;
	for (let i = 0; i < selectorText.length; i++) {
		const ch = selectorText[i];
		if (inString) {
			if (ch === "\\") { i++; continue; }
			if (ch === inString) inString = null;
			continue;
		}
		if (ch === '"' || ch === "'") { inString = ch; continue; }
		if (ch === "(") depth++;
		else if (ch === ")") depth--;
		else if (ch === "[") bracket++;
		else if (ch === "]") bracket--;
		else if (ch === "," && depth === 0 && bracket === 0) {
			const s = selectorText.slice(start, i).trim();
			if (s) results.push(s);
			start = i + 1;
		}
	}
	const tail = selectorText.slice(start).trim();
	if (tail) results.push(tail);
	return results;
}

/**
 * Tokenize a selector into compound tokens. `combinator` is the
 * combinator linking the compound to the next one on its right
 * (" ", ">", "+", "~"); the rightmost token has combinator = null.
 *
 * @param {string} selector
 * @returns {{ compound: string, combinator: string|null }[]}
 */
export function tokenizeSelector(selector) {
	const tokens = [];
	let depth = 0;
	let bracket = 0;
	let inString = null;
	let buf = "";
	const flush = (combinator) => {
		const t = buf.trim();
		if (t) tokens.push({ compound: t, combinator });
		buf = "";
	};
	let i = 0;
	while (i < selector.length) {
		const ch = selector[i];
		if (inString) {
			buf += ch;
			if (ch === "\\" && i + 1 < selector.length) { buf += selector[i + 1]; i += 2; continue; }
			if (ch === inString) inString = null;
			i++;
			continue;
		}
		if (ch === '"' || ch === "'") { inString = ch; buf += ch; i++; continue; }
		if (depth > 0 || bracket > 0) {
			if (ch === "(") depth++;
			else if (ch === ")") depth--;
			else if (ch === "[") bracket++;
			else if (ch === "]") bracket--;
			buf += ch;
			i++;
			continue;
		}
		if (ch === "(") { depth++; buf += ch; i++; continue; }
		if (ch === "[") { bracket++; buf += ch; i++; continue; }
		if (isWhitespace(ch)) {
			let j = i + 1;
			while (j < selector.length && isWhitespace(selector[j])) j++;
			const next = j < selector.length ? selector[j] : "";
			if (next === ">" || next === "+" || next === "~") {
				let k = j + 1;
				while (k < selector.length && isWhitespace(selector[k])) k++;
				flush(next);
				i = k;
				continue;
			}
			if (!next) { i = j; continue; }
			if (buf.trim()) {
				flush(" ");
				i = j;
				continue;
			}
			i = j;
			continue;
		}
		if (ch === ">" || ch === "+" || ch === "~") {
			let k = i + 1;
			while (k < selector.length && isWhitespace(selector[k])) k++;
			flush(ch);
			i = k;
			continue;
		}
		buf += ch;
		i++;
	}
	flush(null);
	return tokens;
}

/**
 * Replace every nesting selector (`&`, CSS Nesting 1 §4) in a selector,
 * leaving an ampersand inside a string or an attribute selector alone.
 *
 * @param {string} selector
 * @param {string} replacement - Selector text to stand in for `&`
 * @returns {string}
 */
export function replaceNestingSelector(selector, replacement) {
	let out = "";
	let inString = null;
	let bracket = 0;
	for (let i = 0; i < selector.length; i++) {
		const ch = selector[i];
		if (ch === "\\") {
			out += selector.slice(i, i + 2);
			i++;
			continue;
		}
		if (inString) {
			if (ch === inString) inString = null;
		} else if (ch === '"' || ch === "'") {
			inString = ch;
		} else if (ch === "[") {
			bracket++;
		} else if (ch === "]") {
			bracket--;
		} else if (ch === "&" && bracket === 0) {
			out += replacement;
			continue;
		}
		out += ch;
	}
	return out;
}

/**
 * Compare selector specificity in ascending cascade order.
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number} Negative when the first selector is less specific.
 */
export function compareSpecificity(a, b) {
	if (a[0] !== b[0]) return a[0] - b[0];
	if (a[1] !== b[1]) return a[1] - b[1];
	return a[2] - b[2];
}

/**
 * Approximate CSS Selectors L4 §17 specificity as [a,b,c] for one complex
 * selector (no top-level comma). a = #id, b = .class/[attr]/:pseudo-class,
 * c = type/::pseudo-element. :where() contributes 0; :is()/:not()/:has()
 * contribute their most-specific argument. Used to order measure-time cascade
 * matches for detached elements where getComputedStyle is unavailable.
 * @param {string} selector
 * @returns {number[]} Specificity in ID, class and type columns.
 */
export function selectorSpecificity(selector) {
	const spec = [0, 0, 0];
	let s = selector;
	const fnRe = /:(is|where|not|has)\(/i;
	let m;
	while ((m = fnRe.exec(s)) !== null) {
		const name = m[1].toLowerCase();
		const open = m.index + m[0].length - 1;
		let depth = 1;
		let j = open + 1;
		for (; j < s.length && depth > 0; j++) {
			if (s[j] === "(") depth++;
			else if (s[j] === ")") depth--;
		}
		const inner = s.slice(open + 1, j - 1);
		if (name !== "where") {
			let best = [0, 0, 0];
			for (const arg of splitSelectorList(inner)) {
				const a = selectorSpecificity(arg);
				if (compareSpecificity(a, best) > 0) best = a;
			}
			spec[0] += best[0];
			spec[1] += best[1];
			spec[2] += best[2];
		}
		s = `${s.slice(0, m.index)} ${s.slice(j)}`;
	}
	s = s.replace(/\s*[>+~]\s*/g, " ");
	spec[0] += (s.match(/#[\w-]+/g) || []).length;
	s = s.replace(/#[\w-]+/g, " ");
	spec[1] += (s.match(/\.[\w-]+/g) || []).length;
	s = s.replace(/\.[\w-]+/g, " ");
	spec[1] += (s.match(/\[[^\]]*\]/g) || []).length;
	s = s.replace(/\[[^\]]*\]/g, " ");
	spec[2] += (s.match(/::[\w-]+/g) || []).length;
	s = s.replace(/::[\w-]+/g, " ");
	spec[1] += (s.match(/:[\w-]+(?:\([^)]*\))?/g) || []).length;
	s = s.replace(/:[\w-]+(?:\([^)]*\))?/g, " ");
	spec[2] += (s.match(/[a-zA-Z][\w-]*/g) || []).length;
	return spec;
}
