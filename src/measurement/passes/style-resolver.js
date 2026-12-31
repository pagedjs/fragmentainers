import { matchFragmentIds } from "../../styles/fragment-ids.js";
import { parseSiblingSelectors, rewriteSiblingSelectors } from "../../styles/sibling-selectors.js";

// Selectors 4 §13.1: `:root` matches only the document's root element, not
// the copy of it that `<content-measure>` holds.
const ROOT_OR_COPY = ":is(:root, :where(html))";
// The first branch keeps a selector that another flow has rewritten.
const ROOT_RE = /:is\(:root, :where\(html\)\)|:root/g;

/**
 * Preserve sibling and id selector matches across breaks. Before user handlers
 * mutate the source, `prepareContent()` marks matching source elements with
 * `data-ref` tokens and rewrites selectors to match those tokens on the
 * source and its clones. It also rewrites `#id` to match every fragment of
 * the element with that id, and `:root` to reach measured content too.
 *
 * `resetRules()`, `restoreContent()` and `destroy()` give up this flow's
 * selector rewrites, and the last flow to do so for a rule restores it.
 * `restoreContent()` also restores the original `data-ref` values.
 * Later edits to either value take precedence.
 *
 * @returns {StyleResolver} Sibling and id selector pass
 */
export class StyleResolver {
	/** @type {{ rule: CSSStyleRule, tokens: import("../../styles/sibling-selectors.js").SiblingBranch[] }[]} */
	#rules = [];
	/** @type {CSSStyleRule[]} */
	#idRules = [];
	/**
	 * The rewritten rules, which flows on one stylesheet share.
	 *
	 * @type {WeakMap<CSSStyleRule, { original: string, written: string, holders: Set<StyleResolver> }>}
	 */
	static #rewrites = new WeakMap();
	/** @type {Set<CSSStyleRule>} */
	#held = new Set();
	/** @type {Map<Element, { original: string|null, written: string }>} */
	#stamps = new Map();

	resetRules() {
		this.#restoreSelectors();
		this.#rules = [];
		this.#idRules = [];
	}

	matchRule({ rule }) {
		if (rule.type === CSSRule.PAGE_RULE) return;
		if (!rule.selectorText) return;
		this.#rewrite(rule, rule.selectorText.replace(ROOT_RE, ROOT_OR_COPY));
		const tokens = parseSiblingSelectors(rule.selectorText).filter((b) => b.token);
		if (tokens.length > 0) this.#rules.push({ rule, tokens });
		this.#collectIdRules(rule);
	}

	/** Collect a rule and the rules nested in it, which the sheet walk leaves out. */
	#collectIdRules(rule) {
		if (rule.selectorText?.includes("#")) this.#idRules.push(rule);
		for (const nested of rule.cssRules ?? []) this.#collectIdRules(nested);
	}

	prepareContent({ content }) {
		const stamps = new Map();
		const seen = new Set();
		for (const { tokens } of this.#rules) {
			for (const { subject, token } of tokens) {
				if (seen.has(token)) continue;
				seen.add(token);
				let matches;
				try {
					matches = content.querySelectorAll(subject);
				} catch {
					continue;
				}
				for (const el of matches) {
					const list = stamps.get(el);
					if (list) list.push(token);
					else stamps.set(el, [token]);
				}
			}
		}
		for (const [el, list] of stamps) {
			const original = this.#stamps.get(el)?.original ?? el.getAttribute("data-ref");
			const written = original ? `${original} ${list.join(" ")}` : list.join(" ");
			this.#stamps.set(el, { original, written });
			el.setAttribute("data-ref", written);
		}

		this.rewriteSelectors();
	}

	rewriteSelectors() {
		for (const { rule } of this.#rules) {
			this.#rewrite(rule, rewriteSiblingSelectors(rule.selectorText));
		}
		for (const rule of this.#idRules) this.#rewrite(rule, matchFragmentIds(rule.selectorText));
	}

	#rewrite(rule, text) {
		const current = rule.selectorText;
		let rewrite = StyleResolver.#rewrites.get(rule);
		// Edited since by someone else: what it says now is the original.
		if (rewrite?.written !== current) rewrite = undefined;
		if (text !== current) {
			rule.selectorText = text;
			// The setter ignores a selector it cannot parse.
			const written = rule.selectorText;
			if (written !== current) {
				rewrite ??= { original: current, written, holders: new Set() };
				rewrite.written = written;
				StyleResolver.#rewrites.set(rule, rewrite);
			}
		}
		if (!rewrite) return;
		rewrite.holders.add(this);
		this.#held.add(rule);
	}

	restoreContent() {
		for (const [el, { original, written }] of this.#stamps) {
			if (el.getAttribute("data-ref") !== written) continue;
			if (original === null) el.removeAttribute("data-ref");
			else el.setAttribute("data-ref", original);
		}
		this.#stamps.clear();
		this.#restoreSelectors();
	}

	destroy() {
		this.#restoreSelectors();
		this.#stamps.clear();
	}

	#restoreSelectors() {
		for (const rule of this.#held) {
			const rewrite = StyleResolver.#rewrites.get(rule);
			if (!rewrite?.holders.delete(this) || rewrite.holders.size > 0) continue;
			if (rule.selectorText === rewrite.written) rule.selectorText = rewrite.original;
			StyleResolver.#rewrites.delete(rule);
		}
		this.#held.clear();
	}
}
