import { LayoutHandler } from "./handler.js";
import { walkSheets, insertWrappedRule } from "../styles/walk-rules.js";

/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { FlowContext } from "../fragmentation/flow-context.js" */
/** @import { FragmentFlow } from "../fragmentation/fragment-flow.js" */
/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { BreakToken } from "../fragmentation/tokens.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */
/** @import { ComposeCallback, LayoutPassInput, LocateFunction } from "./handler.js" */

/**
 * Check a handler class list and copy it. Classes run in list order, so a
 * subclass registered beside its parent runs as a separate handler.
 *
 * @param {Array<typeof LayoutHandler>} classes
 * @returns {Array<typeof LayoutHandler>}
 * @throws {TypeError} for an entry that does not extend LayoutHandler, or a class listed twice
 */
function validateClasses(classes) {
	const seen = new Set();
	for (const Cls of classes) {
		if (typeof Cls !== "function" || !(Cls.prototype instanceof LayoutHandler)) {
			throw new TypeError("Handler must be a class that extends LayoutHandler");
		}
		if (seen.has(Cls)) {
			throw new TypeError(`Handler ${Cls.name} is registered more than once`);
		}
		seen.add(Cls);
	}
	return [...classes];
}

/**
 * Read one reservation amount from a hook result.
 *
 * @param {LayoutHandler} handler
 * @param {string} hook
 * @param {string} field
 * @param {unknown} value
 * @returns {number} CSS pixels; zero for null or undefined.
 * @throws {RangeError} for a negative, non-finite or non-numeric amount
 */
function reservation(handler, hook, field, value) {
	if (value == null) return 0;
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
		throw new RangeError(
			`${handler.constructor.name}.${hook}() returned an invalid ${field}: ${String(value)}`,
		);
	}
	return value;
}

/**
 * Read the compose callback from a hook result.
 *
 * @param {LayoutHandler} handler
 * @param {string} hook
 * @param {unknown} value
 * @returns {ComposeCallback|null}
 * @throws {TypeError} for a value that is neither a function nor null
 */
function composeCallback(handler, hook, value) {
	if (value == null) return null;
	if (typeof value !== "function") {
		throw new TypeError(`${handler.constructor.name}.${hook}() returned a compose that is not a function`);
	}
	return value;
}

/**
 * Owns the handler instances of one flow. Iteration yields initialized
 * instances in registration order. Reinitializing the registry destroys its
 * previous instances.
 *
 * @returns {HandlerRegistry} Handler registry
 */
export class HandlerRegistry {
	#classes;
	#context;
	/** @type {LayoutHandler[]} */
	#handlers = [];
	/** @type {CSSStyleSheet|null} */
	#injectedSheet = null;

	/**
	 * @param {Array<typeof LayoutHandler>} classes - Ordered handler classes.
	 * @param {FlowContext|null} [context] - Passed to every handler's constructor.
	 * @throws {TypeError} for an entry that does not extend LayoutHandler, or a class listed twice
	 */
	constructor(classes, context = null) {
		this.#classes = validateClasses(classes);
		this.#context = context;
	}

	/**
	 * The class list, in instantiation order.
	 *
	 * @returns {Array<typeof LayoutHandler>}
	 */
	get classes() {
		return [...this.#classes];
	}

	/**
	 * Create fresh handler instances and initialize them with options.
	 * Destroys any previous instances first.
	 *
	 * @param {object} [options] - Fragmenter options passed to each `init()`.
	 * @returns {void}
	 */
	init(options = {}) {
		for (const handler of this.#handlers) {
			handler.destroy();
		}
		this.#handlers = [];
		for (const Cls of this.#classes) {
			const handler = new Cls(this.#context);
			handler.init({ options });
			this.#handlers.push(handler);
		}
	}

	// Code driving layout without a Fragmenter (createFragments,
	// runLayoutGenerator) never calls init() explicitly.
	#ensureReady() {
		if (this.#handlers.length === 0 && this.#classes.length > 0) {
			this.init();
		}
	}

	/**
	 * Destroy the handler instances. Classes are kept; the next init()
	 * creates fresh instances.
	 *
	 * @returns {void}
	 */
	destroy() {
		for (const handler of this.#handlers) {
			handler.destroy();
		}
		this.#handlers = [];
		this.#injectedSheet = null;
	}

	/**
	 * Return this flow's instance of exactly `HandlerClass`. Instances of its
	 * subclasses do not match.
	 *
	 * @param {typeof LayoutHandler} HandlerClass
	 * @returns {LayoutHandler|null} Null when the class is not registered or before init().
	 */
	get(HandlerClass) {
		return this.#handlers.find((handler) => handler.constructor === HandlerClass) ?? null;
	}

	/** @returns {Iterator<LayoutHandler>} */
	[Symbol.iterator]() {
		return this.#handlers[Symbol.iterator]();
	}

	/**
	 * Walk the stylesheets once, dispatching each leaf style rule to every
	 * handler, then collect contributed rules into one injected sheet that
	 * cascades after UA and author rules.
	 *
	 * @param {CSSStyleSheet[]} styles - Stylesheets to walk. Not mutated.
	 * @returns {CSSStyleSheet[]} A new array: `styles` plus the injected sheet,
	 *   when any handler contributed rules. Also assigned to `context.styles`.
	 */
	processRules(styles) {
		this.#ensureReady();
		const handlers = this.#handlers;
		const base = this.#injectedSheet ? styles.filter((sheet) => sheet !== this.#injectedSheet) : [...styles];
		this.#injectedSheet = null;

		for (const handler of handlers) handler.resetRules();

		walkSheets(base, (rule, wrappers) => {
			if (rule.selectorText === undefined) return;
			const input = { rule, wrappers };
			for (const handler of handlers) handler.matchRule(input);
		});

		// appendRules sees the author sheets; the injected sheet it builds
		// joins a second, final array.
		if (this.#context) this.#context.styles = [...base];
		const rules = [];
		for (const handler of handlers) handler.appendRules({ rules });
		const result = [...base];
		if (rules.length > 0) {
			const sheet = new CSSStyleSheet();
			for (const rule of rules) insertWrappedRule(sheet, rule, []);
			result.push(sheet);
			this.#injectedSheet = sheet;
		}
		if (this.#context) this.#context.styles = result;
		return result;
	}

	/**
	 * The CSSStyleSheet added by the most recent processRules() call, or null
	 * when no handler contributed rules.
	 *
	 * @returns {CSSStyleSheet|null}
	 */
	getInjectedSheet() {
		return this.#injectedSheet;
	}

	/**
	 * @param {{ content: DocumentFragment|Element }} input
	 * @returns {void}
	 */
	prepareContent(input) {
		this.#ensureReady();
		for (const handler of this.#handlers) handler.prepareContent(input);
	}

	/**
	 * Run restoration in reverse registration order, so a later handler
	 * undoes its changes to an earlier handler's generated nodes first.
	 *
	 * @param {{ content: DocumentFragment|Element }} input
	 * @returns {void}
	 */
	restoreContent(input) {
		for (let i = this.#handlers.length - 1; i >= 0; i--) {
			this.#handlers[i].restoreContent(input);
		}
	}

	/**
	 * @param {{ constraintSpace: ConstraintSpace }} input
	 * @returns {void}
	 */
	applyConstraintSpace(input) {
		this.#ensureReady();
		for (const handler of this.#handlers) handler.applyConstraintSpace(input);
	}

	/**
	 * @param {{ root: Element, segment: number, pass: number }} input
	 * @returns {void}
	 */
	beforeMeasurement(input) {
		this.#ensureReady();
		for (const handler of this.#handlers) handler.beforeMeasurement(input);
	}

	/**
	 * @param {{ root: Element, segment: number, pass: number }} input
	 * @returns {void}
	 */
	afterMeasurement(input) {
		this.#ensureReady();
		for (const handler of this.#handlers) handler.afterMeasurement(input);
	}

	/** @returns {void} */
	releaseMeasurement() {
		for (const handler of this.#handlers) handler.releaseMeasurement();
	}

	/**
	 * Sum every handler's edge reservations and collect their callbacks.
	 *
	 * @param {{ rootNode: LayoutNode, constraintSpace: ConstraintSpace, breakToken: BreakToken|null, layoutChild: Function }} input
	 * @returns {{ reservedBlockStart: number, reservedBlockEnd: number, callbacks: ComposeCallback[] }}
	 */
	beforeContentLayout(input) {
		this.#ensureReady();
		let reservedBlockStart = 0;
		let reservedBlockEnd = 0;
		const callbacks = [];
		for (const handler of this.#handlers) {
			const result = handler.beforeContentLayout(input);
			if (result == null) continue;
			reservedBlockStart += reservation(handler, "beforeContentLayout", "reservedBlockStart", result.reservedBlockStart);
			reservedBlockEnd += reservation(handler, "beforeContentLayout", "reservedBlockEnd", result.reservedBlockEnd);
			const compose = composeCallback(handler, "beforeContentLayout", result.compose);
			if (compose) callbacks.push(compose);
		}
		return { reservedBlockStart, reservedBlockEnd, callbacks };
	}

	/**
	 * @param {LayoutNode} node
	 * @returns {boolean} Whether any handler claims the node.
	 */
	claim(node) {
		this.#ensureReady();
		const input = { node };
		return this.#handlers.some((handler) => handler.claim(input));
	}

	/**
	 * @param {{ node: LayoutNode, constraintSpace: ConstraintSpace, breakToken: BreakToken|null }} input
	 * @returns {ReturnType<LayoutHandler["beforeChildren"]>} The first non-null descriptor.
	 */
	beforeChildren(input) {
		this.#ensureReady();
		for (const handler of this.#handlers) {
			const result = handler.beforeChildren(input);
			if (result) return result;
		}
		return null;
	}

	/**
	 * Sum every handler's additional block-end reservation for one attempt.
	 *
	 * @param {{ fragment: Fragment, constraintSpace: ConstraintSpace, breakToken: BreakToken|null }} input
	 * @returns {{ reservedBlockEnd: number, callbacks: ComposeCallback[] }}
	 */
	afterContentLayout(input) {
		this.#ensureReady();
		let reservedBlockEnd = 0;
		const callbacks = [];
		for (const handler of this.#handlers) {
			const result = handler.afterContentLayout(input);
			if (result == null) continue;
			reservedBlockEnd += reservation(handler, "afterContentLayout", "reservedBlockEnd", result.reservedBlockEnd);
			const compose = composeCallback(handler, "afterContentLayout", result.compose);
			if (compose) callbacks.push(compose);
		}
		return { reservedBlockEnd, callbacks };
	}

	/**
	 * @param {{ pass: number, fromIndex: number }} input
	 * @returns {void}
	 */
	beforeLayoutPass(input) {
		this.#ensureReady();
		for (const handler of this.#handlers) handler.beforeLayoutPass(input);
	}

	/**
	 * @param {LayoutPassInput} input
	 * @returns {Array<{ handler: LayoutHandler, result: { invalidate?: Element[], rebuild?: boolean } }>}
	 */
	afterLayoutPass(input) {
		this.#ensureReady();
		const results = [];
		for (const handler of this.#handlers) {
			const result = handler.afterLayoutPass(input);
			if (result) results.push({ handler, result });
		}
		return results;
	}

	/**
	 * Ask each listed handler whether it accepts its unsettled work.
	 *
	 * @param {LayoutHandler[]} handlers - Handlers with outstanding invalidations.
	 * @param {LayoutPassInput} input
	 * @returns {LayoutHandler[]} The handlers that did not accept.
	 */
	onPassLimit(handlers, input) {
		return handlers.filter((handler) => handler.onPassLimit(input)?.accept !== true);
	}

	/**
	 * @param {{ fragments: readonly Fragment[], locate: LocateFunction }} input
	 * @returns {void}
	 */
	afterLayout(input) {
		for (const handler of this.#handlers) handler.afterLayout(input);
	}

	/**
	 * Collect handler sheets for the flow's scoped stylesheet.
	 *
	 * @returns {CSSStyleSheet[]}
	 */
	getAdoptedSheets() {
		const sheets = [];
		for (const handler of this.#handlers) sheets.push(...handler.getAdoptedSheets());
		return sheets;
	}

	/**
	 * @param {{ fromIndex: number, indexOffset: number, fragments: readonly Fragment[], locate: LocateFunction }} input
	 * @returns {void}
	 */
	beforeComposition(input) {
		this.#ensureReady();
		for (const handler of this.#handlers) handler.beforeComposition(input);
	}

	/**
	 * @param {{ element: Element, fragment: Fragment }} input
	 * @returns {void}
	 */
	afterCompose(input) {
		this.#ensureReady();
		for (const handler of this.#handlers) handler.afterCompose(input);
	}

	/**
	 * Return handlers that run a parallel flow, paired with their flow.
	 *
	 * @returns {Array<{ handler: LayoutHandler, flow: FragmentFlow }>}
	 */
	getFlows() {
		this.#ensureReady();
		const result = [];
		for (const handler of this.#handlers) {
			const flow = handler.getFlow();
			if (flow) result.push({ handler, flow });
		}
		return result;
	}
}
