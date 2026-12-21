import { splitSelectorList, tokenizeSelector, STRUCTURAL_PSEUDO_RE } from "./selector-utils.js";

// A trailing pseudo-element, which `:is()` cannot contain.
const TRAILING_PSEUDO_ELEMENT_RE = /(::[\w-]+(?:\([^)]*\))?|:(?:before|after|first-line|first-letter))$/;
const TOKEN_RE = /^frag-[0-9a-z]+$/;
const NATIVE_GUARD = ":where(:not(fragment-container *, :host *))";
const STAMP_OPEN = ':where([data-ref~="';
const STAMP_CLOSE = '"]):is(';

/**
 * @typedef {object} SiblingBranch
 * @property {string} selector - The branch as the author wrote it.
 * @property {string} subject - The branch without its trailing pseudo-element.
 * @property {string} pseudo - The trailing pseudo-element, or "".
 * @property {string|null} token - The `data-ref` token clones match by, or
 *   null when the branch does not depend on siblings.
 * @property {boolean} rewritten - Whether the branch is already in rewritten form.
 */

/**
 * Whether a selector's match depends on what a clone in a fragmentainer does
 * not share with its source: its siblings, or having no role, since a
 * continuation is given one.
 *
 * @param {string} selector - One branch of a selector list
 * @returns {boolean}
 */
function dependsOnSiblings(selector) {
	STRUCTURAL_PSEUDO_RE.lastIndex = 0;
	if (STRUCTURAL_PSEUDO_RE.test(selector)) return true;
	if (/\[\s*role\s*\]/i.test(selector)) return true;
	return tokenizeSelector(selector).some(
		(token) => token.combinator === "+" || token.combinator === "~",
	);
}

/**
 * The `data-ref` token for a selector subject: `frag-` and a 53-bit hash
 * (cyrb53) in base 36, so any flow or stylesheet producer derives the same
 * token from the same subject without sharing state.
 *
 * @param {string} subject
 * @returns {string}
 */
export function siblingSelectorToken(subject) {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < subject.length; i++) {
		const ch = subject.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return `frag-${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}

// Index of the `)` closing the `(` at `open`, skipping strings, escapes and
// brackets; -1 when unbalanced.
function closingParen(text, open) {
	let depth = 0;
	let quote = null;
	for (let i = open; i < text.length; i++) {
		const ch = text[i];
		if (ch === "\\") {
			i++;
			continue;
		}
		if (quote) {
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") quote = ch;
		else if (ch === "(") depth++;
		else if (ch === ")" && --depth === 0) return i;
	}
	return -1;
}

function splitPseudoElement(selector) {
	const m = selector.match(TRAILING_PSEUDO_ELEMENT_RE);
	const pseudo = m ? m[0] : "";
	return { subject: pseudo ? selector.slice(0, -pseudo.length) : selector, pseudo };
}

// The two branches `rewriteSiblingSelectors` emits for one sibling-dependent
// branch, or null when `first` and `second` are not exactly that pair.
function parseRewrittenPair(first, second) {
	if (!first.startsWith(":is(") || second === undefined) return null;
	const close = closingParen(first, 3);
	if (close < 0 || !first.startsWith(NATIVE_GUARD, close + 1)) return null;
	const subject = first.slice(4, close);
	const pseudo = first.slice(close + 1 + NATIVE_GUARD.length);
	if (pseudo && splitPseudoElement(pseudo).pseudo !== pseudo) return null;
	if (!second.startsWith(STAMP_OPEN)) return null;
	const end = second.indexOf(STAMP_CLOSE, STAMP_OPEN.length);
	if (end < 0) return null;
	const token = second.slice(STAMP_OPEN.length, end);
	if (!TOKEN_RE.test(token)) return null;
	if (second.slice(end + STAMP_CLOSE.length) !== `${subject}, *)${pseudo}`) return null;
	return { selector: subject + pseudo, subject, pseudo, token, rewritten: true };
}

/**
 * Parse a selector list into its author branches, recognising branches that
 * `rewriteSiblingSelectors` already rewrote (as written or as CSSOM
 * serializes them) and recovering their original text and token.
 *
 * @param {string} selectorText
 * @returns {SiblingBranch[]}
 */
export function parseSiblingSelectors(selectorText) {
	const branches = splitSelectorList(selectorText);
	const result = [];
	for (let i = 0; i < branches.length; i++) {
		const pair = parseRewrittenPair(branches[i], branches[i + 1]);
		if (pair) {
			result.push(pair);
			i++;
			continue;
		}
		const selector = branches[i];
		const { subject, pseudo } = splitPseudoElement(selector);
		const token = dependsOnSiblings(selector) ? siblingSelectorToken(subject) : null;
		result.push({ selector, subject, pseudo, token, rewritten: false });
	}
	return result;
}

/**
 * Rewrite a selector list so each sibling-dependent branch S matches a
 * source element or its composed clone by the `data-ref` token T, and
 * matches natively everywhere else:
 * `:is(S):where(:not(fragment-container *, :host *)), :where([data-ref~="T"]):is(S, *)`,
 * with any trailing pseudo-element after each. `:host *` covers the
 * measurement shadow tree, where a forced break detaches earlier top-level
 * siblings: a native match there would be measured and never composed.
 * Specificity is unchanged: `:where()` adds none and `:is(S, *)` adds
 * exactly S's. Branches that do not depend on siblings, and branches already
 * rewritten, are kept as they are.
 *
 * @param {string} selectorText
 * @returns {string} The rewritten list; `selectorText` itself when nothing changes.
 */
export function rewriteSiblingSelectors(selectorText) {
	const branches = parseSiblingSelectors(selectorText);
	if (!branches.some((b) => b.token && !b.rewritten)) return selectorText;
	return branches
		.map(({ selector, subject, pseudo, token }) => {
			if (!token) return selector;
			return (
				`:is(${subject})${NATIVE_GUARD}${pseudo}, ` +
				`${STAMP_OPEN}${token}${STAMP_CLOSE}${subject}, *)${pseudo}`
			);
		})
		.join(", ");
}

/**
 * Undo `rewriteSiblingSelectors`, giving back the author's selector list.
 *
 * @param {string} selectorText
 * @returns {string}
 */
export function restoreSiblingSelectors(selectorText) {
	const branches = parseSiblingSelectors(selectorText);
	if (!branches.some((b) => b.rewritten)) return selectorText;
	return branches.map((b) => b.selector).join(", ");
}
