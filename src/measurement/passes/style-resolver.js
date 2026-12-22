import { parseSiblingSelectors, rewriteSiblingSelectors } from "../../styles/sibling-selectors.js";

// Selectors 4 §13.1: `:root` matches only the document's root element, not
// the copy of it that `<content-measure>` holds.
const ROOT_OR_COPY = ":is(:root, :where(html))";

/**
 * Preserve sibling selector matches across breaks. Before user handlers
 * mutate the source, `prepareContent()` marks matching source elements with
 * `data-ref` tokens and rewrites selectors to match those tokens on the
 * source and its clones. `:root` is rewritten to reach measured content too.
 */
export class StyleResolver {
	/** @type {{ rule: CSSStyleRule, tokens: import("../../styles/sibling-selectors.js").SiblingBranch[] }[]} */
	#rules = [];
	/** @type {{ rule: CSSStyleRule, original: string, written: string }[]} */
	#rewritten = [];
	/** @type {Map<Element, { original: string|null, written: string }>} */
	#stamps = new Map();

	resetRules() {
		this.#restoreSelectors();
		this.#rules = [];
	}

	matchRule({ rule }) {
		if (rule instanceof CSSPageRule) return;
		if (!rule.selectorText) return;
		this.#rewrite(rule, rule.selectorText.replaceAll(":root", ROOT_OR_COPY));
		const tokens = parseSiblingSelectors(rule.selectorText).filter((b) => b.token);
		if (tokens.length > 0) this.#rules.push({ rule, tokens });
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

		for (const { rule } of this.#rules) {
			this.#rewrite(rule, rewriteSiblingSelectors(rule.selectorText));
		}
	}

	#rewrite(rule, text) {
		const original = rule.selectorText;
		if (text === original) return;
		rule.selectorText = text;
		// The setter ignores a selector it cannot parse.
		const written = rule.selectorText;
		if (written !== original) this.#rewritten.push({ rule, original, written });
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
		for (const { rule, original, written } of this.#rewritten.reverse()) {
			if (rule.selectorText === written) rule.selectorText = original;
		}
		this.#rewritten = [];
	}
}
