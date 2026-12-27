import { hasNativePseudo } from "../../markers.js";
import { splitSelectorList } from "../../styles/selector-utils.js";
import { matchFragmentIds } from "../../styles/fragment-ids.js";
import { parseSiblingSelectors, rewriteSiblingSelectors } from "../../styles/sibling-selectors.js";
import { walkSheets } from "../../styles/walk-rules.js";
import { contentRendersAsText, parseContentValue } from "../../styles/css-values.js";
// Materialized pseudos are upgraded elements, so the class has to be
// registered before this pass creates the first one.
import "../../components/frag-pseudo.js";

const PSEUDO_TAG = "FRAG-PSEUDO";
const PSEUDOS = ["before", "after"];
const PSEUDO_RE = /::(before|after)/;
const PSEUDO_END_RE = /::(before|after)\s*$/;
// A quoted string, an escape, or the nesting selector.
const NESTING_RE = /(["'])(?:\\.|(?!\1)[^\\])*\1|\\.|&/g;
// Parses candidate selectors: querySelector throws on one it cannot match.
const HOST_PROBE = document.createDocumentFragment();
// Selector state an inserted child changes for its parent.
const CHILD_STATE_RE = /:(?:empty|blank|has)\b/i;
// Grouping preambles whose condition an inserted child could change.
const STRUCTURAL_WRAPPER_RE = /^@container\b|:(?:empty|blank|has|nth-|first-|last-|only-)|[+~]/i;

/**
 * Check whether an element is a materialized pseudo element.
 * @param {Element} element
 * @returns {boolean}
 */
export function isPseudoElement(element) {
	return element.tagName === PSEUDO_TAG;
}

function extractPseudo(selector) {
	const match = selector.match(PSEUDO_END_RE);
	return match ? match[1] : null;
}

/**
 * Replace each `&` in a nested selector, outside strings and escapes, with
 * the parent selector list it stands for.
 *
 * @param {string} selector
 * @param {string} parent
 * @returns {string}
 */
function resolveNesting(selector, parent) {
	return selector.replace(NESTING_RE, (match) => (match === "&" ? `:is(${parent})` : match));
}

// A declared `content` other than none/normal can generate a box.
function generatesContent(content) {
	return content.length > 0 && content !== "none" && content !== "normal";
}

function wrapRule(ruleText, wrappers) {
	let css = ruleText;
	for (let i = wrappers.length - 1; i >= 0; i--) {
		css = `${wrappers[i]} { ${css} }`;
	}
	return css;
}

/**
 * @typedef {object} PseudoEntry
 * @property {Element} el
 * @property {"before"|"after"} which
 * @property {string} text
 * @property {boolean} quotes - Whether it opens or closes a quotation
 * @property {string} display
 * @property {boolean} [relocates] - Whether the content stays on the element's own pseudo
 * @property {Element} [synthetic]
 */

/**
 * Materializes `::before` and `::after` for layout measurement.
 *
 * Rule matching emits companion styles for synthetic `<frag-pseudo>` children;
 * beforeMeasure creates those children. Content requiring live resolution,
 * such as `counter()`, remains on the synthetic element's own pseudo. Elements
 * marked with markNativePseudo() retain native browser pseudo handling.
 */
export class PseudoElements {
	/** @type {import("../../fragmentation/flow-context.js").FlowContext|null} */
	context;
	#rules = [];
	#hasPseudoRules = false;
	/** @type {{ before: Set<string>, after: Set<string> }|null} */
	#hosts = { before: new Set(), after: new Set() };
	/** @type {{ before: boolean, after: boolean }} */
	#relocating = { before: false, after: false };
	/** @type {{ before: string|null, after: string|null }|null} */
	#hostSelectors = null;
	/** @type {boolean|null} */
	#insertionInert = null;
	/** @type {Element[]} */
	#synthetics = [];
	/** @type {Array<{ el: Element, attribute: string }>} */
	#resolved = [];
	#siblingTokens;

	/**
	 * @param {import("../../fragmentation/flow-context.js").FlowContext|null} [context]
	 * @param {object} [options]
	 * @param {boolean} [options.siblingTokens] - Whether StyleResolver stamps sibling tokens.
	 */
	constructor(context = null, { siblingTokens = true } = {}) {
		this.context = context;
		this.#siblingTokens = siblingTokens;
	}

	/**
	 * Whether a processed rule gives a pseudo element live content, which
	 * stays on the synthetic element's own pseudo.
	 *
	 * @returns {boolean}
	 */
	get hasLiveContent() {
		return this.#relocating.before || this.#relocating.after;
	}

	resetRules() {
		this.#rules = [];
		this.#hasPseudoRules = false;
		this.#hosts = { before: new Set(), after: new Set() };
		this.#relocating = { before: false, after: false };
		this.#hostSelectors = null;
		this.#insertionInert = null;
	}

	matchRule({ rule, wrappers = [] }) {
		const copyText = this.#siblingTokens ? rewriteSiblingSelectors(rule.selectorText) : rule.selectorText;
		if (PSEUDO_RE.test(rule.selectorText)) {
			this.#addHosts(splitSelectorList(rule.selectorText), rule.style);
			this.#addCopies(splitSelectorList(copyText), rule.style, wrappers);
		}
		// The rule walk stops at style rules, so nested rules are read here.
		if (rule instanceof CSSStyleRule && rule.cssRules.length > 0) {
			this.#addNestedRules(rule.cssRules, rule.selectorText, copyText, wrappers);
		}
	}

	#addHosts(selectors, style) {
		const content = style.getPropertyValue("content").trim();
		if (!generatesContent(content)) return;
		const relocates = !contentRendersAsText(content);
		for (const sel of selectors) {
			const pseudo = extractPseudo(sel);
			if (!pseudo) continue;
			this.#addHost(pseudo, sel.replace(PSEUDO_END_RE, "").trim() || "*");
			if (relocates) this.#relocating[pseudo] = true;
		}
	}

	#addCopies(selectors, style, wrappers) {
		const styleSelectors = [];
		const relocateSelectors = [];

		const content = style.getPropertyValue("content").trim();
		const hasContent = content.length > 0;
		const contentIsStringOnly = hasContent && contentRendersAsText(content);
		const contentPriority = style.getPropertyPriority("content");
		const contentPrioritySuffix = contentPriority ? ` !${contentPriority}` : "";

		for (const sel of selectors.map(matchFragmentIds)) {
			const pseudo = extractPseudo(sel);
			if (!pseudo) continue;
			// CSS Cascade 6 §3.5.3: a scoped selector has to mention `:scope` for
			// its ancestors to match outside the scoping root.
			const fragSel = `${sel.replace(PSEUDO_END_RE, "").trim()} > frag-pseudo[data-pseudo="${pseudo}"]:where(:scope, *)`;
			styleSelectors.push(fragSel);
			// Written text takes the pseudo's place, whatever the declaration's
			// importance and layer.
			if (hasContent) relocateSelectors.push(`${fragSel}:where(:not([data-frag-text]))::${pseudo}`);
		}

		if (styleSelectors.length === 0) return;

		this.#hasPseudoRules = true;

		const styleDecls = [];
		for (let i = 0; i < style.length; i++) {
			const prop = style[i];
			if (prop === "content") continue;
			const val = style.getPropertyValue(prop);
			const priority = style.getPropertyPriority(prop);
			styleDecls.push(`${prop}: ${val}${priority ? " !" + priority : ""}`);
		}
		if (styleDecls.length > 0) {
			this.#rules.push(
				wrapRule(
					`${styleSelectors.join(", ")} { ${styleDecls.join("; ")}; }`,
					wrappers,
				),
			);
		}

		if (relocateSelectors.length > 0) {
			const relocatedContent = contentIsStringOnly ? "none" : content;
			this.#rules.push(
				wrapRule(
					`${relocateSelectors.join(", ")} { content: ${relocatedContent}${contentPrioritySuffix}; }`,
					wrappers,
				),
			);
		}
	}

	#addNestedRules(rules, hostParent, copyParent, wrappers) {
		for (const rule of rules) {
			if (!(rule instanceof CSSStyleRule)) {
				if (rule.cssRules) {
					const preamble = rule.cssText.slice(0, rule.cssText.indexOf("{")).trim();
					this.#addNestedRules(rule.cssRules, hostParent, copyParent, [...wrappers, preamble]);
				}
				continue;
			}
			let hostResolved = null;
			// A quoted `&` is text, not the nesting selector.
			if (hostParent === null || /["']/.test(rule.selectorText)) {
				this.#hosts = null;
			} else {
				hostResolved = splitSelectorList(rule.selectorText).map((sel) =>
					sel.replaceAll("&", `:is(${hostParent})`),
				);
				this.#addHosts(hostResolved, rule.style);
			}
			const copyResolved = splitSelectorList(rule.selectorText).map((sel) =>
				resolveNesting(sel, copyParent),
			);
			this.#addCopies(copyResolved, rule.style, wrappers);
			if (rule.cssRules.length > 0) {
				this.#addNestedRules(
					rule.cssRules,
					hostResolved && hostResolved.join(", "),
					copyResolved.join(", "),
					wrappers,
				);
			}
		}
	}

	#addHost(pseudo, selector) {
		if (!this.#hosts) return;
		try {
			HOST_PROBE.querySelector(selector);
			this.#hosts[pseudo].add(selector);
		} catch {
			this.#hosts = null;
		}
	}

	appendRules({ rules }) {
		if (!this.#hasPseudoRules) return;
		for (const rule of this.#rules) {
			rules.push(rule);
		}
		rules.push("[data-frag-resolved-before]::before { content: none !important; }");
		rules.push("[data-frag-resolved-after]::after { content: none !important; }");
	}

	/**
	 * Create an element for each pseudo-element under a root that has none.
	 *
	 * @param {{ root: Element }} input
	 * @returns {PseudoEntry[]} Those created
	 */
	beforeMeasure({ root: contentRoot }) {
		this.#hostSelectors ??= this.#resolveHostSelectors();
		if (!this.#hostSelectors.before && !this.#hostSelectors.after) return [];

		const candidates = [];
		for (const which of PSEUDOS) {
			const selector = this.#hostSelectors[which];
			if (!selector) continue;
			for (const el of contentRoot.querySelectorAll(selector)) {
				if (el.tagName === PSEUDO_TAG) continue;
				if (isMaterialized(el, which) || hasNativePseudo(el, which)) continue;
				candidates.push({ el, which });
			}
		}
		if (candidates.length === 0) return [];

		this.#insertionInert ??= this.#readInsertionInert();
		const early =
			this.#insertionInert &&
			this.#hostSelectors.before !== "*" &&
			!contentRoot.querySelector("style, link");

		if (early) {
			for (const entry of candidates) insertSynthetic(entry);
			for (const entry of candidates) readPseudo(entry);
			for (const entry of candidates) {
				if (entry.text !== null) this.#readRelocation(entry);
			}
		} else {
			for (const entry of candidates) readPseudo(entry);
			for (const entry of candidates) {
				if (entry.text !== null) insertSynthetic(entry);
			}
			for (const entry of candidates) {
				if (entry.text !== null) this.#readRelocation(entry);
			}
		}

		const created = candidates.filter((entry) => entry.text !== null);
		for (const { text, synthetic } of candidates) if (text === null) synthetic?.remove();
		this.materialize(created);
		return created;
	}

	/**
	 * Create the elements of pseudo-elements whose styles were read, here or in
	 * another document.
	 *
	 * @param {PseudoEntry[]} entries
	 * @returns {void}
	 */
	materialize(entries) {
		for (const entry of entries) {
			if (!entry.synthetic) insertSynthetic(entry);
			this.#synthetics.push(entry.synthetic);
			const attribute = `data-frag-resolved-${entry.which}`;
			if (!entry.el.hasAttribute(attribute)) this.#resolved.push({ el: entry.el, attribute });
			materializePseudo(entry);
		}
	}

	#readRelocation(entry) {
		if (!this.#relocating[entry.which]) return;
		const relocated = getComputedStyle(entry.synthetic, "::" + entry.which).content;
		entry.relocates = relocated !== "" && relocated !== "none" && relocated !== "normal";
	}

	#readInsertionInert() {
		const styles = this.context?.styles;
		if (!styles) return false;
		let inert = true;
		const check = (rule, wrappers) => {
			if (!inert || !(rule instanceof CSSStyleRule)) return;
			if (wrappers.some((w) => STRUCTURAL_WRAPPER_RE.test(w))) {
				inert = false;
				return;
			}
			for (const branch of parseSiblingSelectors(rule.selectorText)) {
				if (branch.rewritten) continue;
				if (branch.token || CHILD_STATE_RE.test(branch.selector)) {
					inert = false;
					return;
				}
			}
			for (const child of rule.cssRules) {
				if (child instanceof CSSStyleRule) check(child, wrappers);
				else if (child.cssRules) {
					const preamble = child.cssText.slice(0, child.cssText.indexOf("{")).trim();
					for (const nested of child.cssRules) check(nested, [...wrappers, preamble]);
				}
			}
		};
		walkSheets(styles, check);
		return inert;
	}

	#resolveHostSelectors() {
		if (!this.#hosts) return { before: "*", after: "*" };
		const selectors = {};
		for (const which of PSEUDOS) {
			selectors[which] = this.#hosts[which].size > 0 ? [...this.#hosts[which]].join(", ") : null;
		}
		return selectors;
	}

	restoreContent() {
		for (const synthetic of this.#synthetics) synthetic.remove();
		for (const { el, attribute } of this.#resolved) el.removeAttribute(attribute);
		this.#synthetics = [];
		this.#resolved = [];
	}

	destroy() {
		this.#synthetics = [];
		this.#resolved = [];
	}
}

function isMaterialized(el, which) {
	const candidate = which === "before" ? el.firstElementChild : el.lastElementChild;
	return candidate?.tagName === PSEUDO_TAG && candidate.dataset.pseudo === which;
}

function insertSynthetic(entry) {
	const synthetic = document.createElement("frag-pseudo");
	synthetic.setAttribute("role", "none");
	synthetic.dataset.pseudo = entry.which;
	if (entry.which === "before") {
		entry.el.insertBefore(synthetic, entry.el.firstChild);
	} else {
		entry.el.appendChild(synthetic);
	}
	entry.synthetic = synthetic;
}

function readPseudo(entry) {
	const pseudoStyle = getComputedStyle(entry.el, "::" + entry.which);
	const content = pseudoStyle.content;
	entry.text = null;
	if (!content || content === "none" || content === "normal") return;
	// The UA stylesheet gives `q` its marks, which the browser draws.
	if (entry.el.localName === "q" && /^(?:open|close)-quote$/.test(content)) return;
	entry.text = parseContentValue(content).text;
	entry.quotes = content.includes(entry.which === "before" ? "open-quote" : "close-quote");
	entry.display = pseudoStyle.display;
}

function materializePseudo({ el, which, synthetic, text, quotes, display, relocates }) {
	if (!relocates) {
		synthetic.textContent = text;
		if (display && display !== "inline") {
			synthetic.style.display = display;
		}
	} else {
		if (display === "block" || display === "flex" || display === "grid") {
			synthetic.style.display = display;
		} else if (display === "inline-block") {
			synthetic.style.display = "inline-block";
		}
	}

	el.setAttribute(`data-frag-resolved-${which}`, quotes ? "quote" : "");
}
