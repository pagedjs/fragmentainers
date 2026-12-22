import { splitSelectorList } from "../../styles/selector-utils.js";
import { buildRule } from "../../styles/utils.js";

const BACKGROUND_PROPS = new Set([
	"background", "background-color", "background-image", "background-position",
	"background-size", "background-repeat", "background-attachment",
	"background-origin", "background-clip",
]);

function safeMatches(el, selector) {
	try {
		return el.matches(selector);
	} catch {
		return false;
	}
}

function wrap(ruleText, wrappers) {
	let css = ruleText;
	for (let i = wrappers.length - 1; i >= 0; i--) {
		css = `${wrappers[i]} { ${css} }`;
	}
	return css;
}

const SCOPE_RE = /:scope\b/;
const MEASURE_SLOT_SELECTOR = ":host(content-measure) slot";
const MEASURE_HOST_SELECTOR = ":host(content-measure)";

/**
 * Rewrites `body` and `html` selectors for `<content-measure>`'s shadow DOM
 * and `<fragment-container>`'s `@scope` stylesheet. Only runs for page-based
 * flows.
 */
export class BodyRewriter {
	#enabled = false;
	#matches = [];

	init({ options: { isPageBased = false } = {} }) {
		this.#enabled = isPageBased;
	}

	resetRules() {
		this.#matches = [];
	}

	/**
	 * @param {object} input
	 * @param {CSSStyleRule} input.rule
	 * @param {string[]} input.wrappers
	 * @param {boolean} [input.fromHandler] - Whether a handler's `appendRules()` contributed the rule.
	 * @returns {void}
	 */
	matchRule({ rule, wrappers, fromHandler = false }) {
		if (!this.#enabled) return;
		let selector = rule.selectorText;
		if (fromHandler) {
			// `:scope` is the fragment-container in a handler rule, but
			// `matches()` binds it to the element it is called on.
			selector = splitSelectorList(selector).filter((part) => !SCOPE_RE.test(part)).join(", ");
			if (!selector) return;
		}
		const matchesBody = safeMatches(document.body, selector);
		const matchesHtml = safeMatches(document.documentElement, selector);
		if (matchesBody || matchesHtml) {
			this.#matches.push({
				rule,
				fromHandler,
				matchesBody,
				matchesHtml,
				wrappers: [...wrappers],
			});
		}
	}

	/**
	 * @param {object} input
	 * @param {string[]} input.rules - Receives the rewritten rules.
	 * @param {boolean} input.fromHandler - Which rules to rewrite: those of handlers, or the author's.
	 * @returns {void}
	 */
	appendRules({ rules, fromHandler }) {
		if (!this.#enabled) return;
		const matches = this.#matches.filter((match) => match.fromHandler === fromHandler);
		const resolvesFontSize = !fromHandler && matches.some(({ rule }) => rule.style.fontSize);
		const isCopied = (p) => p !== "font-size" || !resolvesFontSize;
		for (const { rule, matchesBody, matchesHtml, wrappers } of matches) {
			if (matchesBody) {
				const measureSlot = buildRule(
					MEASURE_SLOT_SELECTOR,
					rule.style,
					(p) => !BACKGROUND_PROPS.has(p) && isCopied(p),
				);
				if (measureSlot) rules.push(wrap(measureSlot, wrappers));

				const scopeAll = buildRule(":scope", rule.style, isCopied);
				if (scopeAll) rules.push(wrap(scopeAll, wrappers));
			}
			if (matchesHtml && !matchesBody) {
				const measureHost = buildRule(MEASURE_HOST_SELECTOR, rule.style, isCopied);
				if (measureHost) rules.push(wrap(measureHost, wrappers));

				const scopeAll = buildRule(":scope", rule.style, isCopied);
				if (scopeAll) rules.push(wrap(scopeAll, wrappers));
			}
		}
		if (resolvesFontSize) {
			// CSS Fonts 4 §2.5: a relative font size resolves against the parent's,
			// and the slot and the pages already descend from a body that has it.
			const { fontSize } = getComputedStyle(document.body);
			rules.push(`${MEASURE_SLOT_SELECTOR}, :scope { font-size: ${fontSize}; }`);
		}
	}
}
