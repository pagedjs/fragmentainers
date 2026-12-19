import { LayoutHandler } from "./handler.js";

// Structural and sibling selectors can match differently once the content is
// split into segments, and pseudo-element rules style boxes added later.
const UNRESOLVABLE_RE = /:(?:nth-|first-|last-|only-|empty|has\()|[~+]|::?(?:before|after|marker)\b/;

const PROBE = document.createDocumentFragment();

const WRITING_MODE_PROPERTIES = ["writing-mode", "all"];
const PRINCIPAL_PROPERTIES = ["writing-mode", "direction", "all"];

/**
 * @param {CSSStyleDeclaration} style
 * @param {string[]} properties
 * @returns {boolean}
 */
function declaresAny(style, properties) {
	return properties.some((property) => style.getPropertyValue(property) !== "");
}

/**
 * @param {CSSRuleList} rules
 * @param {string[]} properties
 * @returns {boolean}
 */
function nestedDeclaresAny(rules, properties) {
	for (const rule of rules) {
		if (rule.style && declaresAny(rule.style, properties)) return true;
		if (rule.cssRules && nestedDeclaresAny(rule.cssRules, properties)) return true;
	}
	return false;
}

/**
 * Find the source elements a style rule gives `writing-mode`. `writing-mode`
 * inherits, so only these (and elements with an inline style) can differ
 * from their parent; layout skips the computed read for every other element.
 * The results are `FlowContext.writingModeElements` and
 * `FlowContext.writingModeRules`.
 *
 * @returns {WritingModes} Writing mode handler
 */
export class WritingModes extends LayoutHandler {
	/**
	 * Selectors of the rules that declare `writing-mode`, or null when one
	 * cannot be resolved against the source and every element is read.
	 *
	 * @type {string[]|null}
	 */
	#selectors = [];
	/** Whether a rule declares `writing-mode`, `direction` or `all`. */
	#declaresPrincipal = false;

	resetRules() {
		this.#selectors = [];
		this.#declaresPrincipal = false;
	}

	matchRule({ rule }) {
		if (!(rule instanceof CSSStyleRule)) return;
		const nested = rule.cssRules.length > 0;
		if (!this.#declaresPrincipal) {
			this.#declaresPrincipal =
				declaresAny(rule.style, PRINCIPAL_PROPERTIES) ||
				(nested && nestedDeclaresAny(rule.cssRules, PRINCIPAL_PROPERTIES));
		}
		if (!this.#selectors) return;
		if (declaresAny(rule.style, WRITING_MODE_PROPERTIES)) this.#add(rule.selectorText);
		// Nested rules: their selectors stand for the parent's selector list.
		if (nested && nestedDeclaresAny(rule.cssRules, WRITING_MODE_PROPERTIES)) {
			this.#selectors = null;
		}
	}

	#add(selectorText) {
		if (!this.#selectors) return;
		try {
			PROBE.querySelector(selectorText);
		} catch {
			this.#selectors = null;
			return;
		}
		if (UNRESOLVABLE_RE.test(selectorText)) this.#selectors = null;
		else this.#selectors.push(selectorText);
	}

	prepareContent({ content }) {
		if (!this.context) return;
		this.context.writingModeRules = this.#declaresPrincipal;
		if (!this.#selectors) {
			this.context.writingModeElements = null;
			return;
		}
		const elements = new Set();
		if (this.#selectors.length > 0) {
			for (const el of content.querySelectorAll(this.#selectors.join(", "))) elements.add(el);
		}
		this.context.writingModeElements = elements;
	}
}
