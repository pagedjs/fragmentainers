import { LayoutHandler } from "./handler.js";
import { parseSiblingSelectors, rewriteSiblingSelectors } from "../styles/sibling-selectors.js";

/**
 * Preserve sibling selector matches across breaks. Before measurement,
 * `prepareContent()` marks matching source elements with `data-ref` tokens
 * and rewrites selectors to match those tokens on the source and its clones.
 *
 * `resetRules()`, `restoreContent()` and `destroy()` undo this flow's selector
 * rewrites. `restoreContent()` also restores the original `data-ref` values.
 * Later edits to either value take precedence.
 *
 * @param {import("../fragmentation/flow-context.js").FlowContext|null} [context] - Owning flow
 * @returns {StyleResolver} Sibling selector handler
 */
class StyleResolver extends LayoutHandler {
	/** @type {{ rule: CSSStyleRule, tokens: import("../styles/sibling-selectors.js").SiblingBranch[] }[]} */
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
			const original = rule.selectorText;
			const text = rewriteSiblingSelectors(original);
			if (text === original) continue;
			rule.selectorText = text;
			// The setter ignores a selector it cannot parse.
			const written = rule.selectorText;
			if (written !== original) this.#rewritten.push({ rule, original, written });
		}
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
		for (const { rule, original, written } of this.#rewritten) {
			if (rule.selectorText === written) rule.selectorText = original;
		}
		this.#rewritten = [];
	}
}

export { StyleResolver };
