import { LayoutHandler } from "./handler.js";
import { hasNativePseudo } from "../markers.js";
import { splitSelectorList } from "../styles/selector-utils.js";
import { rewriteSiblingSelectors } from "../styles/sibling-selectors.js";
import { StyleResolver } from "./style-resolver.js";
import { contentRendersAsText, parseContentValue } from "../styles/css-values.js";
// Materialized pseudos are upgraded elements, so the class has to be
// registered before this handler creates the first one.
import "../components/frag-pseudo.js";

const PSEUDO_TAG = "FRAG-PSEUDO";
const PSEUDOS = ["before", "after"];
const PSEUDO_RE = /::(before|after)/;
const PSEUDO_END_RE = /::(before|after)\s*$/;
// A quoted string, an escape, or the nesting selector.
const NESTING_RE = /(["'])(?:\\.|(?!\1)[^\\])*\1|\\.|&/g;
// Parses candidate selectors: querySelector throws on one it cannot match.
const HOST_PROBE = document.createDocumentFragment();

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
 * Materializes `::before` and `::after` for layout measurement.
 *
 * Rule matching emits companion styles for synthetic `<frag-pseudo>` children;
 * beforeMeasurement creates those children. Content requiring live resolution,
 * such as `counter()`, remains on the synthetic element's own pseudo. Elements
 * marked with markNativePseudo() retain native browser pseudo handling.
 *
 * @returns {PseudoElements} Pseudo-element layout handler
 */
export class PseudoElements extends LayoutHandler {
	#rules = [];
	#hasPseudoRules = false;
	/**
	 * Selectors of the elements the processed rules give `::before` and
	 * `::after` content, per pseudo, or null when one cannot be resolved and
	 * every element is checked.
	 *
	 * @type {{ before: Set<string>, after: Set<string> }|null}
	 */
	#hosts = { before: new Set(), after: new Set() };
	/**
	 * Per pseudo, whether a processed rule declares content that relocates
	 * (anything but strings and `attr()`). Without one the relocation rules
	 * all compute to `none`, so their read is skipped.
	 *
	 * @type {{ before: boolean, after: boolean }}
	 */
	#relocating = { before: false, after: false };
	/** @type {{ before: string|null, after: string|null }|null} */
	#hostSelectors = null;
	/** @type {Element[]} */
	#synthetics = [];
	/** @type {Array<{ el: Element, attribute: string }>} */
	#resolved = [];
	// Whether StyleResolver stamps the sibling tokens copies are rewritten to.
	#siblingTokens = false;

	resetRules() {
		this.#rules = [];
		this.#hasPseudoRules = false;
		this.#hosts = { before: new Set(), after: new Set() };
		this.#relocating = { before: false, after: false };
		this.#hostSelectors = null;
		this.#siblingTokens = !!this.context?.handlers?.get(StyleResolver);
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

	/**
	 * Add the hosts of the selectors' content-generating `::before`/`::after`.
	 *
	 * @param {string[]} selectors - Author selector branches
	 * @param {CSSStyleDeclaration} style - The rule's declarations
	 */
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

	/**
	 * Copy a pseudo rule onto the `<frag-pseudo>` that stands in for it: every
	 * declaration but `content` onto the element, and `content` onto the
	 * element's own pseudo, where `counter()` and other live values resolve.
	 *
	 * @param {string[]} selectors - Selector branches, with sibling-dependent
	 *   subjects rewritten to the tokens StyleResolver stamps
	 * @param {CSSStyleDeclaration} style - The rule's declarations
	 * @param {string[]} wrappers - Grouping rule preambles, outermost first
	 */
	#addCopies(selectors, style, wrappers) {
		const styleSelectors = [];
		const relocateSelectors = [];

		const content = style.getPropertyValue("content").trim();
		const hasContent = content.length > 0;
		const contentIsStringOnly = hasContent && contentRendersAsText(content);
		const contentPriority = style.getPropertyPriority("content");
		const contentPrioritySuffix = contentPriority ? ` !${contentPriority}` : "";

		for (const sel of selectors) {
			const pseudo = extractPseudo(sel);
			if (!pseudo) continue;
			const fragSel = `${sel.replace(PSEUDO_END_RE, "").trim()} > frag-pseudo[data-pseudo="${pseudo}"]`;
			styleSelectors.push(fragSel);
			if (hasContent) relocateSelectors.push(`${fragSel}::${pseudo}`);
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

	/**
	 * Add the hosts and copies of the `::before`/`::after` rules nested in a
	 * style rule. Chromium serializes every nested selector with an explicit
	 * `&`, which stands for the parent's selector list. Nested selectors keep
	 * their author form: StyleResolver stamps tokens only for top-level rules.
	 *
	 * @param {CSSRuleList} rules
	 * @param {string|null} hostParent - The enclosing rule's resolved author
	 *   selector list, or null once a quoted `&` made hosts unresolvable
	 * @param {string} copyParent - The enclosing rule's resolved copy selector list
	 * @param {string[]} wrappers - Grouping rule preambles, outermost first
	 */
	#addNestedRules(rules, hostParent, copyParent, wrappers) {
		for (const rule of rules) {
			if (!(rule instanceof CSSStyleRule)) {
				// Conditional groups (@media, @supports, …) keep the parent.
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
			// Unqueryable (e.g. `::part()` in the base): check every element.
			this.#hosts = null;
		}
	}

	appendRules({ rules }) {
		if (!this.#hasPseudoRules) return;
		for (const rule of this.#rules) {
			rules.push(rule);
		}
		// Global suppression rules. These use data-frag-resolved-*
		// attribute selectors that only match after beforeMeasurement
		// sets the attributes, so they're safe to include from the start.
		rules.push("[data-frag-resolved-before]::before { content: none !important; }");
		rules.push("[data-frag-resolved-after]::after { content: none !important; }");
	}

	beforeMeasurement({ root: contentRoot }) {
		// Without a rule giving ::before/::after content only UA pseudos (`q`
		// quotes) can generate content, and those are left native.
		this.#hostSelectors ??= this.#resolveHostSelectors();
		if (!this.#hostSelectors.before && !this.#hostSelectors.after) return;

		// Reads, then writes, then the one read those writes make necessary.
		// Interleaving them per element costs a style recalc per element; in
		// passes the whole root costs two.
		const pending = [];
		for (const which of PSEUDOS) {
			const selector = this.#hostSelectors[which];
			if (!selector) continue;
			for (const el of contentRoot.querySelectorAll(selector)) {
				if (el.tagName === PSEUDO_TAG) continue;
				const entry = pendingPseudo(el, which);
				if (entry) pending.push(entry);
			}
		}
		if (pending.length === 0) return;

		for (const entry of pending) {
			const synthetic = document.createElement("frag-pseudo");
			synthetic.setAttribute("role", "none");
			synthetic.dataset.pseudo = entry.which;
			if (entry.which === "before") {
				entry.el.insertBefore(synthetic, entry.el.firstChild);
			} else {
				entry.el.appendChild(synthetic);
			}
			entry.synthetic = synthetic;
			this.#synthetics.push(synthetic);
		}

		// The relocation rule cascades against the same declarations as the
		// source rule, so its computed result is the winning mode: `none`
		// means a string/attr rule won and the text belongs in the DOM.
		// An empty string still relocates — `var(--x, "")` fills in on a
		// later layout pass once the custom property resolves.
		for (const entry of pending) {
			if (!this.#relocating[entry.which]) continue;
			const relocated = getComputedStyle(entry.synthetic, "::" + entry.which).content;
			entry.relocates = relocated !== "" && relocated !== "none" && relocated !== "normal";
		}

		for (const entry of pending) {
			const attribute = `data-frag-resolved-${entry.which}`;
			if (!entry.el.hasAttribute(attribute)) this.#resolved.push({ el: entry.el, attribute });
			materializePseudo(entry);
		}
	}

	/**
	 * The selector of the elements whose `::before` or `::after` is read.
	 * A `q` host of either pseudo is read for both: its UA quotes generate
	 * content no processed rule accounts for.
	 *
	 * @returns {{ before: string|null, after: string|null }}
	 */
	#resolveHostSelectors() {
		if (!this.#hosts) return { before: "*", after: "*" };
		const selectors = {};
		for (const which of PSEUDOS) {
			const own = [...this.#hosts[which]];
			const other = this.#hosts[which === "before" ? "after" : "before"];
			if (other.size > 0) own.push(`q:is(${[...other].join(", ")})`);
			selectors[which] = own.length > 0 ? own.join(", ") : null;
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

/**
 * What materializing `which` on `el` needs, read from computed style, or null
 * when the pseudo resolves to nothing, is already materialized, or is left
 * native. Reads only.
 *
 * @param {Element} el
 * @param {"before"|"after"} which
 * @returns {{ el: Element, which: string, text: string, display: string }|null}
 */
function pendingPseudo(el, which) {
	// Already materialized (an earlier arrangement) or native: decided
	// without the style read.
	const candidate = which === "before" ? el.firstElementChild : el.lastElementChild;
	if (candidate?.tagName === PSEUDO_TAG && candidate.dataset.pseudo === which) return null;
	if (hasNativePseudo(el, which)) return null;

	const pseudoStyle = getComputedStyle(el, "::" + which);
	const content = pseudoStyle.content;
	if (!content || content === "none" || content === "normal") return null;

	return { el, which, text: parseContentValue(content).text, display: pseudoStyle.display };
}

/** Writes only: fill the inserted synthetic and mark its element resolved. */
function materializePseudo({ el, which, synthetic, text, display, relocates }) {
	if (!relocates) {
		synthetic.textContent = text;
		if (display && display !== "inline") {
			synthetic.style.display = display;
		}
	} else {
		// Match the original pseudo's display so padding/sizing behaves
		// identically (inline padding doesn't affect line height,
		// inline-block does).
		if (display === "block" || display === "flex" || display === "grid") {
			synthetic.style.display = display;
		} else if (display === "inline-block") {
			synthetic.style.display = "inline-block";
		}
	}

	el.setAttribute(`data-frag-resolved-${which}`, "");
}
