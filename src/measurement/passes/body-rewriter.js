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

const SIZING_PROPS = new Set([
	"block-size", "min-block-size", "max-block-size",
	"height", "min-height", "max-height",
	"width", "min-width", "max-width",
]);
const SCOPE_RE = /:scope\b/;
const LAYER_RE = /^@layer\b/i;
const MEASURE_SLOT_SELECTOR = ":host(content-measure) slot";
const MEASURE_HOST_SELECTOR = ":host(content-measure)";
const BLOCK_SIZE_RESET =
	":scope { block-size: revert-layer; min-block-size: revert-layer; max-block-size: revert-layer; }";
const BLOCK_SIZE_RESET_IMPORTANT =
	":scope { block-size: revert-layer !important; min-block-size: revert-layer !important; max-block-size: revert-layer !important; }";

function sizingResetPriority(style) {
	let priority = 0;
	for (let i = 0; i < style.length; i++) {
		const prop = style[i];
		if (!SIZING_PROPS.has(prop)) continue;
		if (style.getPropertyPriority(prop) === "important") return 2;
		priority = 1;
	}
	return priority;
}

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
		let unlayeredReset = 0;
		for (const { rule, matchesBody, matchesHtml, wrappers } of matches) {
			if (matchesBody) {
				const measureSlot = buildRule(
					MEASURE_SLOT_SELECTOR,
					rule.style,
					(p) => !BACKGROUND_PROPS.has(p) && isCopied(p),
				);
				if (measureSlot) rules.push(wrap(measureSlot, wrappers));
			} else if (matchesHtml) {
				const measureHost = buildRule(MEASURE_HOST_SELECTOR, rule.style, isCopied);
				if (measureHost) rules.push(wrap(measureHost, wrappers));
			}

			const scopeAll = buildRule(":scope", rule.style, isCopied);
			if (scopeAll) {
				const resetPriority = fromHandler ? 0 : sizingResetPriority(rule.style);
				if (wrappers.some((w) => LAYER_RE.test(w))) {
					const reset =
						resetPriority === 2
							? ` ${BLOCK_SIZE_RESET_IMPORTANT}`
							: resetPriority === 1
								? ` ${BLOCK_SIZE_RESET}`
								: "";
					rules.push(wrap(`${scopeAll}${reset}`, wrappers));
				} else {
					if (resetPriority > unlayeredReset) unlayeredReset = resetPriority;
					rules.push(wrap(scopeAll, wrappers));
				}
			}
		}
		if (unlayeredReset > 0) {
			// CSS Cascade 5 §7.3.5: revert-layer clears block-size declarations in
			// this layer, falling back to `:host`; `!important` is used only when
			// an author rule used it, so normal handler rules still win after it.
			rules.push(unlayeredReset === 2 ? BLOCK_SIZE_RESET_IMPORTANT : BLOCK_SIZE_RESET);
		}
		if (resolvesFontSize) {
			// CSS Fonts 4 §2.5: a relative font size resolves against the parent's,
			// and the slot and the pages already descend from a body that has it.
			const { fontSize } = getComputedStyle(document.body);
			rules.push(`${MEASURE_SLOT_SELECTOR}, :scope { font-size: ${fontSize}; }`);
		}
	}
}
