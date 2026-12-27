import { walkSheets, insertWrappedRule } from "../styles/walk-rules.js";
import { BodyRewriter } from "./passes/body-rewriter.js";
import { StyleResolver } from "./passes/style-resolver.js";
import { PseudoElements } from "./passes/pseudo-elements.js";
import { EmulatePrintPixelRatio } from "./passes/normalize.js";

/** @import { FlowContext } from "../fragmentation/flow-context.js" */

/**
 * Coordinates the engine's 4 internal plumbing passes around user handler
 * hooks so ordering invariants (style pass after `appendRules()`,
 * `StyleResolver` before user `prepareContent()`, LIFO restore) are enforced
 * in one place.
 */
export class InternalPasses {
	#context;
	#bodyRewriter;
	#styleResolver;
	#pseudoElements;
	#normalize;

	/** @param {FlowContext|null} [context] */
	constructor(context = null) {
		this.#context = context;
		this.#bodyRewriter = new BodyRewriter();
		this.#styleResolver = new StyleResolver();
		this.#pseudoElements = new PseudoElements(context, { siblingTokens: true });
		this.#normalize = new EmulatePrintPixelRatio(context);
	}

	/**
	 * Initialize passes with flow options.
	 *
	 * @param {object} [options]
	 * @returns {void}
	 */
	init(options = {}) {
		this.#bodyRewriter.init({ options });
		this.#normalize.init({ options });
	}

	/**
	 * Run the rule and source phases around those of the handlers.
	 *
	 * @param {DocumentFragment|Element} content
	 * @param {CSSStyleSheet[]} styles
	 * @returns {CSSStyleSheet[]} The style sheets to measure with
	 */
	prepare(content, styles) {
		const { handlers } = this.#context;
		// User rule hooks run first so internal passes (including PseudoElements)
		// see handler-injected rules; StyleResolver stamps before user
		// prepareContent so sibling selectors survive node relocation.
		const userRules = handlers.processRules(styles);
		const rules = this.processRules(userRules.styles, userRules.injectedSheet);
		handlers.setInjectedSheet(rules.injectedSheet);
		this.prepareBeforeHandlers({ content });
		handlers.prepareContent({ content });
		return rules.styles;
	}

	/**
	 * Walk author stylesheets plus the user handler-injected sheet, then add
	 * internal rules to the injected sheet. Rewritten author rules go before the
	 * handler rules, which win over them at equal specificity.
	 *
	 * @param {CSSStyleSheet[]} styles - Author stylesheets plus user injected sheet (if any).
	 * @param {CSSStyleSheet|null} injectedSheet - User handler injected sheet, if any.
	 * @returns {{ styles: CSSStyleSheet[], injectedSheet: CSSStyleSheet|null }}
	 */
	processRules(styles, injectedSheet = null) {
		this.#bodyRewriter.resetRules();
		this.#styleResolver.resetRules();
		this.#pseudoElements.resetRules();
		this.#normalize.resetRules();

		walkSheets(styles, (rule, wrappers) => {
			if (rule.selectorText === undefined) return;
			const fromHandler = injectedSheet !== null && rule.parentStyleSheet === injectedSheet;
			const input = { rule, wrappers, fromHandler };
			this.#bodyRewriter.matchRule(input);
			this.#styleResolver.matchRule(input);
			this.#pseudoElements.matchRule(input);
			this.#normalize.matchRule(input);
		});

		const authorRules = [];
		this.#bodyRewriter.appendRules({ rules: authorRules, fromHandler: false });
		const rules = [];
		this.#bodyRewriter.appendRules({ rules, fromHandler: true });
		this.#pseudoElements.appendRules({ rules });

		const result = [...styles];
		let sheet = injectedSheet;
		if (authorRules.length > 0 || rules.length > 0) {
			if (!sheet) {
				sheet = new CSSStyleSheet();
				result.push(sheet);
			}
			for (const rule of authorRules.reverse()) insertWrappedRule(sheet, rule, [], 0);
			for (const rule of rules) insertWrappedRule(sheet, rule, []);
		}

		if (this.#context) {
			this.#context.styles = result;
		}
		return { styles: result, injectedSheet: sheet };
	}

	/**
	 * Source preparation run BEFORE user `prepareContent()` so sibling
	 * selectors keep matching after handlers relocate source nodes.
	 *
	 * @param {{ content: DocumentFragment|Element }} input
	 * @returns {void}
	 */
	prepareBeforeHandlers(input) {
		this.#styleResolver.prepareContent(input);
	}

	/** @returns {boolean} Whether a materialized pseudo can hold content only its own pseudo resolves. */
	get hasLiveContent() {
		return this.#pseudoElements.hasLiveContent;
	}

	/**
	 * Internal write phase before user `beforeMeasure()`.
	 *
	 * @param {{ root: Element, segment: number, pass: number }} input
	 * @returns {void}
	 */
	beforeMeasure(input) {
		this.#pseudoElements.beforeMeasure(input);
	}

	/**
	 * Create the pseudo-elements that were found in another document.
	 *
	 * @param {import("./passes/pseudo-elements.js").PseudoEntry[]} entries
	 * @returns {void}
	 */
	materializePseudos(entries) {
		this.#pseudoElements.materialize(entries);
	}

	/**
	 * Internal read phase before user `afterMeasure()`.
	 *
	 * @param {{ root: Element, segment: number, pass: number }} input
	 * @returns {void}
	 */
	afterMeasure(input) {
		this.#normalize.afterMeasure(input);
	}

	/**
	 * Undo source changes. Run after the handlers' restoration, which can put
	 * back a materialized pseudo-element that a handler had replaced.
	 *
	 * @param {{ content: DocumentFragment|Element }} input
	 * @returns {void}
	 */
	restoreContent(input) {
		this.#pseudoElements.restoreContent(input);
		this.#styleResolver.restoreContent(input);
	}

	/**
	 * Release resources held by internal passes.
	 *
	 * @returns {void}
	 */
	destroy() {
		this.#styleResolver.destroy();
		this.#pseudoElements.destroy();
	}
}
