import { LayoutHandler } from "./handler.js";
import { walkSheets, insertWrappedRule } from "../styles/walk-rules.js";

/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { FlowContext } from "../fragmentation/flow-context.js" */
/** @import { FragmentFlow } from "../fragmentation/fragment-flow.js" */
/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { BreakToken } from "../fragmentation/tokens.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */
/** @import { PageConstraints } from "../resolvers/page-resolver.js" */
/** @import { RegionConstraints } from "../resolvers/region-resolver.js" */
/** @import { ChildClaim, LayoutChildFunction, LayoutPassInput, LocateFunction } from "./handler.js" */

/**
 * @typedef {object} HandlerPlacement
 * @property {ChildClaim[]} claims - Children claimed by the handler on this fragmentainer.
 * @property {unknown} data - Settled handler data for this fragmentainer.
 * @property {unknown} breakData - Settled handler data for the next fragmentainer.
 * @property {boolean} hasPending - Whether the handler still has deferred content.
 */

/**
 * The part of a placement `beforeFragmentLayout()` supplies.
 *
 * @typedef {Omit<HandlerPlacement, "claims">} HandlerData
 */

/**
 * Block-edge reservation totals in CSS pixels.
 *
 * @typedef {{ blockStart: number, blockEnd: number }} ReservedBlockEdges
 */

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
 * Add one hook result's `reserved` amounts to the running totals.
 *
 * @param {ReservedBlockEdges} total - Updated in place.
 * @param {LayoutHandler} handler
 * @param {string} hook
 * @param {unknown} reserved
 * @returns {void}
 * @throws {RangeError} when `reserved` is not an object, or an amount in it is invalid
 */
function addReserved(total, handler, hook, reserved) {
	if (reserved == null) return;
	if (typeof reserved !== "object") {
		throw new RangeError(
			`${handler.constructor.name}.${hook}() returned an invalid reserved: ${String(reserved)}`,
		);
	}
	total.blockStart += reservation(handler, hook, "reserved.blockStart", reserved.blockStart);
	total.blockEnd += reservation(handler, hook, "reserved.blockEnd", reserved.blockEnd);
}

/**
 * Owns the handler instances of one flow. Iteration yields initialized
 * instances in registration order. Reinitializing the registry destroys its
 * previous instances.
 */
export class HandlerRegistry {
	#classes;
	#context;
	/** @type {LayoutHandler[]} */
	#handlers = [];
	/** @type {CSSStyleSheet|null} */
	#injectedSheet = null;
	/** @type {{ handler: LayoutHandler, claim: ChildClaim }[]} */
	#attemptClaims = [];
	#claimsSuspended = false;
	/** @type {Set<LayoutHandler>} Handlers running a hook that can call `layoutChild()`. */
	#running = new Set();
	/** @type {LayoutChildFunction|null} */
	#runLayout = null;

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
		this.#attemptClaims = [];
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
		this.#attemptClaims = [];
	}

	/**
	 * Supply the layout driver behind the hooks' `layoutChild()`. The driver
	 * imports the flow context, which owns this registry, so importing it here
	 * would close a module cycle.
	 *
	 * @param {LayoutChildFunction} runLayout
	 * @returns {void}
	 */
	setLayoutDriver(runLayout) {
		this.#runLayout = runLayout;
	}

	/** @type {LayoutChildFunction} */
	#layoutChild = (child, constraintSpace, breakToken = null) => {
		if (!this.#runLayout) throw new Error("layoutChild() needs a Fragmenter to run layout");
		const claims = this.#attemptClaims;
		this.#attemptClaims = [];
		try {
			const result = this.#runLayout(child, constraintSpace, breakToken);
			return { fragment: result.fragment, breakToken: result.breakToken };
		} finally {
			this.#attemptClaims = claims;
		}
	};

	/**
	 * Run a hook that receives `layoutChild()`. The handler is not offered the
	 * boxes inside the one it lays out: claims made there are discarded, so a box
	 * it claimed would be missing from the result.
	 *
	 * @template T
	 * @param {LayoutHandler} handler
	 * @param {() => T} hook
	 * @returns {T}
	 */
	#runHook(handler, hook) {
		this.#running.add(handler);
		try {
			return hook();
		} finally {
			this.#running.delete(handler);
		}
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
	 * Walk author stylesheets once, dispatching each leaf style rule to every
	 * handler, then collect contributed rules into an injected sheet that
	 * cascades after author rules.
	 *
	 * @param {CSSStyleSheet[]} styles - Author stylesheets. Not mutated.
	 * @returns {{ styles: CSSStyleSheet[], injectedSheet: CSSStyleSheet|null }}
	 */
	processRules(styles) {
		this.#ensureReady();
		const handlers = this.#handlers;
		const base = this.#injectedSheet ? styles.filter((sheet) => sheet !== this.#injectedSheet) : [...styles];
		this.#injectedSheet = null;

		walkSheets(base, (rule, wrappers) => {
			if (rule.selectorText === undefined) return;
			const input = { rule, wrappers };
			for (const handler of handlers) handler.matchRule(input);
		});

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
		return { styles: result, injectedSheet: this.#injectedSheet };
	}

	/**
	 * Record an injected sheet produced by combining user and internal passes.
	 *
	 * @param {CSSStyleSheet|null} sheet
	 * @returns {void}
	 */
	setInjectedSheet(sheet) {
		this.#injectedSheet = sheet;
	}

	/**
	 * The CSSStyleSheet added by the most recent rule pass, or null when no
	 * rules were contributed.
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
	 * Run restoration in reverse registration order: each handler's
	 * `restoreContent()` runs before its `stamps.restore()`.
	 *
	 * @param {{ content: DocumentFragment|Element }} input
	 * @returns {void}
	 */
	restoreContent(input) {
		for (let i = this.#handlers.length - 1; i >= 0; i--) {
			const handler = this.#handlers[i];
			handler.restoreContent(input);
			if (handler.hasStamps) {
				handler.stamps.restore(input.content);
			}
		}
	}

	/**
	 * @param {{ root: Element, segment: number, pass: number }} input
	 * @returns {void}
	 */
	beforeMeasure(input) {
		this.#ensureReady();
		for (const handler of this.#handlers) handler.beforeMeasure(input);
	}

	/**
	 * @param {{ root: Element, segment: number, pass: number }} input
	 * @returns {void}
	 */
	afterMeasure(input) {
		this.#ensureReady();
		for (const handler of this.#handlers) handler.afterMeasure(input);
	}

	/**
	 * Reset engine-tracked claims for a new main-flow layout attempt (including
	 * `earlyBreak` retries).
	 *
	 * @returns {void}
	 */
	beginAttempt() {
		this.#attemptClaims = [];
	}

	/**
	 * How many claims the attempt holds, for `dropClaimsAfter()`.
	 *
	 * @returns {number}
	 */
	get claimCount() {
		return this.#attemptClaims.length;
	}

	/**
	 * Drop the claims made since `count` was read, when the layout that made
	 * them is discarded within an attempt.
	 *
	 * @param {number} count
	 * @returns {void}
	 */
	dropClaimsAfter(count) {
		this.#attemptClaims.length = Math.min(count, this.#attemptClaims.length);
	}

	/**
	 * Run a layout whose boxes are not offered to `claimChild()`.
	 *
	 * @template T
	 * @param {() => T} run
	 * @returns {T}
	 */
	withoutClaims(run) {
		const suspended = this.#claimsSuspended;
		this.#claimsSuspended = true;
		try {
			return run();
		} finally {
			this.#claimsSuspended = suspended;
		}
	}

	/**
	 * Sum every handler's edge reservations, pass each handler the `breakData`
	 * it settled on for the previous fragmentainer, and collect what each one
	 * returned.
	 *
	 * @param {{ node: LayoutNode, constraintSpace: ConstraintSpace, constraints: PageConstraints|RegionConstraints|null, breakToken: BreakToken|null }} input
	 * @param {Map<LayoutHandler, HandlerPlacement>|null} [previousPlacements]
	 * @returns {{ reserved: ReservedBlockEdges, hasPending: boolean, results: Map<LayoutHandler, HandlerData> }}
	 */
	beforeFragmentLayout({ node, constraintSpace, constraints, breakToken }, previousPlacements = null) {
		this.#ensureReady();
		const reserved = { blockStart: 0, blockEnd: 0 };
		let hasPending = false;
		const results = new Map();
		for (const handler of this.#handlers) {
			const input = {
				node,
				get edges() {
					return node.edges;
				},
				constraintSpace,
				constraints,
				breakToken,
				breakData: previousPlacements?.get(handler)?.breakData,
				layoutChild: this.#layoutChild,
			};
			const result = this.#runHook(handler, () => handler.beforeFragmentLayout(input));
			if (result == null) continue;
			addReserved(reserved, handler, "beforeFragmentLayout", result.reserved);
			const pending = Boolean(result.hasPending);
			if (pending) hasPending = true;
			if (result.data !== undefined || result.breakData !== undefined || pending) {
				results.set(handler, { data: result.data, breakData: result.breakData, hasPending: pending });
			}
		}
		return { reserved, hasPending, results };
	}

	/**
	 * Offer a block child to handlers in registration order. The first truthy
	 * result wins and records the child under that handler's attempt claims. A
	 * handler that is laying out a box with `layoutChild()` is not offered the
	 * boxes inside it.
	 *
	 * @param {{ node: LayoutNode, child: LayoutNode, constraintSpace: ConstraintSpace, breakToken: BreakToken|null }} offer
	 *   `node` is the child's container.
	 * @returns {boolean} Whether any handler claimed the child.
	 */
	claimChild({ node, child, constraintSpace, breakToken }) {
		if (this.#claimsSuspended) return false;
		this.#ensureReady();
		if (this.#handlers.length === 0) return false;
		const input = {
			child,
			get edges() {
				return node.edges;
			},
			constraintSpace,
			breakToken,
			layoutChild: this.#layoutChild,
		};
		for (const handler of this.#handlers) {
			if (this.#running.has(handler)) continue;
			if (this.#runHook(handler, () => handler.claimChild(input))) {
				// Composition reads the claim after the container has left the
				// document, so its edges are resolved here.
				const claim = { child, edges: node.edges, constraintSpace, breakToken };
				this.#attemptClaims.push({ handler, claim });
				return true;
			}
		}
		return false;
	}

	/**
	 * Collect all non-null `beforeChildren` descriptors in registration order.
	 *
	 * @param {{ node: LayoutNode, constraintSpace: ConstraintSpace, breakToken: BreakToken|null }} container
	 * @returns {Array<{ child: LayoutNode, constraintSpace?: ConstraintSpace, isRepeated?: boolean }>}
	 */
	beforeChildren({ node, constraintSpace, breakToken }) {
		this.#ensureReady();
		const results = [];
		const input = {
			node,
			get edges() {
				return node.edges;
			},
			constraintSpace,
			breakToken,
		};
		for (const handler of this.#handlers) {
			const result = handler.beforeChildren(input);
			if (result) results.push(result);
		}
		return results;
	}

	/**
	 * Inspect a main-flow attempt with each handler's engine-tracked claims and
	 * `beforeFragmentLayout()` data. Returns the summed reservations and the
	 * placements to keep if the attempt settles.
	 *
	 * @param {{ fragment: Fragment, constraintSpace: ConstraintSpace, constraints: PageConstraints|RegionConstraints|null, breakToken: BreakToken|null }} input
	 * @param {Map<LayoutHandler, HandlerData>|null} [beforeResults]
	 * @returns {{ reserved: ReservedBlockEdges, hasPending: boolean, placements: Map<LayoutHandler, HandlerPlacement> }}
	 */
	afterFragmentLayout({ fragment, constraintSpace, constraints, breakToken }, beforeResults = null) {
		this.#ensureReady();
		const reserved = { blockStart: 0, blockEnd: 0 };
		let hasPending = false;
		const placements = new Map();
		const attemptClaims = this.#attemptClaims;
		for (const handler of this.#handlers) {
			const claims = attemptClaims.filter((entry) => entry.handler === handler).map(({ claim }) => claim);
			const before = beforeResults?.get(handler);
			const input = {
				fragment,
				claims,
				data: before?.data,
				constraintSpace,
				constraints,
				breakToken,
				layoutChild: this.#layoutChild,
			};
			const result = this.#runHook(handler, () => handler.afterFragmentLayout(input));
			addReserved(reserved, handler, "afterFragmentLayout", result?.reserved);
			const data = result?.data !== undefined ? result.data : before?.data;
			const breakData = result?.breakData !== undefined ? result.breakData : before?.breakData;
			const pending = typeof result?.hasPending === "boolean"
				? result.hasPending
				: Boolean(before?.hasPending);
			if (pending) hasPending = true;
			if (claims.length > 0 || data !== undefined || breakData !== undefined || pending) {
				placements.set(handler, { claims, data, breakData, hasPending: pending });
			}
		}
		return { reserved, hasPending, placements };
	}

	/**
	 * @param {LayoutPassInput} input
	 * @returns {Array<{ handler: LayoutHandler, result: { invalidate?: Element[], rebuild?: boolean } }>}
	 */
	afterPass(input) {
		this.#ensureReady();
		const results = [];
		for (const handler of this.#handlers) {
			const result = handler.afterPass(input);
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
	 * @param {{ fragments: readonly Fragment[], indexOffset: number, locate: LocateFunction }} input
	 * @returns {void}
	 */
	afterLayout(input) {
		for (const handler of this.#handlers) handler.afterLayout(input);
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
	 * Compose handler-owned content into a non-blank `<fragment-container>`.
	 *
	 * @param {{ element: Element, fragment: Fragment, placements: Map<LayoutHandler, HandlerPlacement>|null }} input
	 * @returns {void}
	 */
	composeFragment({ element, fragment, placements }) {
		this.#ensureReady();
		for (const handler of this.#handlers) {
			const entry = placements?.get(handler);
			handler.composeFragment({
				element,
				fragment,
				claims: entry?.claims ?? [],
				data: entry?.data,
			});
		}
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
	 * Return active parallel flows in handler registration order.
	 *
	 * @returns {FragmentFlow[]}
	 */
	getFlows() {
		this.#ensureReady();
		const result = [];
		for (const handler of this.#handlers) {
			const flow = handler.getFlow();
			if (flow) result.push(flow);
		}
		return result;
	}
}
