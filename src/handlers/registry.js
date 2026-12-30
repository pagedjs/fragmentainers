import { LayoutHandler, REMOVED } from "./handler.js";
import { walkSheets, insertWrappedRule } from "../styles/walk-rules.js";

/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { FlowContext } from "../fragmentation/flow-context.js" */
/** @import { FragmentFlow } from "../fragmentation/fragment-flow.js" */
/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { BreakToken } from "../fragmentation/tokens.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */
/** @import { PageConstraints } from "../resolvers/page-resolver.js" */
/** @import { RegionConstraints } from "../resolvers/region-resolver.js" */
/** @import { LayoutChildFunction, LayoutPassInput, LocateFunction } from "./handler.js" */

/**
 * @typedef {object} HandlerPlacement
 * @property {unknown} data - Settled handler data for this fragmentainer.
 * @property {unknown} breakData - Settled handler data for the next fragmentainer.
 * @property {boolean} hasPending - Whether the handler still has deferred content.
 * @property {Element[]} [placed] - Source elements the handler renders in this fragmentainer.
 */

/**
 * How a box was laid out, by the engine or by a handler.
 *
 * @typedef {object} NodeLayout
 * @property {Fragment|null} [fragment]
 * @property {BreakToken|null} [breakToken]
 * @property {number} [breakScore]
 * @property {boolean} [isPushed] - The container breaks before the box.
 */

/**
 * A box handlers can lay out.
 *
 * @typedef {{ node: LayoutNode, constraintSpace: ConstraintSpace, breakToken: BreakToken|null, isRoot?: boolean }} OfferedBox
 */

/** Thrown out of a handler whose `layout()` has no result to return. */
const INTERRUPTED = Symbol("layout interrupted");

/**
 * Block-edge reservation totals in CSS pixels.
 *
 * @typedef {{ blockStart: number, blockEnd: number }} ReservedBlockEdges
 */

/**
 * Check a handler list of classes or pre-constructed instances and split it
 * into ordered classes plus any instances supplied for the first `init()`.
 * Classes run in list order, so a subclass registered beside its parent runs
 * as a separate handler.
 *
 * @param {Array<typeof LayoutHandler | LayoutHandler>} entries
 * @returns {{ classes: Array<typeof LayoutHandler>, prebuilt: Map<typeof LayoutHandler, LayoutHandler> }}
 * @throws {TypeError} for an entry that is neither a LayoutHandler subclass nor instance, or a class listed twice
 */
function validateHandlers(entries) {
	const classes = [];
	const prebuilt = new Map();
	const seen = new Set();
	for (const entry of entries) {
		let Cls;
		if (typeof entry === "function" && entry.prototype instanceof LayoutHandler) {
			Cls = entry;
		} else if (entry instanceof LayoutHandler) {
			Cls = entry.constructor;
			prebuilt.set(Cls, entry);
		} else {
			throw new TypeError("Handler must be a class that extends LayoutHandler, or a LayoutHandler instance");
		}
		if (seen.has(Cls)) {
			throw new TypeError(`Handler ${Cls.name} is registered more than once`);
		}
		seen.add(Cls);
		classes.push(Cls);
	}
	return { classes, prebuilt };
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
 * What `layoutNode()` receives. Most handlers only look at the node, so
 * `layout()` is made when one reads it.
 */
class NodeInput {
	#run;
	#layout = null;
	/** @type {NodeLayout|null} */
	#result = null;
	#size = null;

	/**
	 * @param {OfferedBox} box
	 * @param {ConstraintSpace} constraintSpace
	 * @param {LayoutChildFunction} layoutChild
	 * @param {(constraintSpace: ConstraintSpace) => NodeLayout} run - What `layout()` runs.
	 */
	constructor({ node, breakToken, isRoot = false }, constraintSpace, layoutChild, run) {
		this.node = node;
		this.constraintSpace = constraintSpace;
		this.breakToken = breakToken;
		this.isRoot = isRoot;
		this.layoutChild = layoutChild;
		this.#run = run;
	}

	/** @returns {import("./handler.js").LayoutFunction} */
	get layout() {
		return (this.#layout ??= ({ constraintSpace = this.constraintSpace } = {}) => {
			if (!this.#run) throw new Error("layoutNode() called layout() twice");
			const run = this.#run;
			this.#run = null;
			const result = run(constraintSpace);
			this.#result = result;
			if (result.isPushed) throw INTERRUPTED;
			const { fragment, breakToken } = result;
			this.#size = fragment && { fragment, blockSize: fragment.blockSize, inlineSize: fragment.inlineSize };
			return { fragment, breakToken };
		});
	}

	/** What `layout()` produced, or null when the handler did not call it. */
	static layoutOf(input) {
		return input.#result;
	}

	/** The fragment `layout()` returned and its sizes before the handler changed them. */
	static sizeOf(input) {
		return input.#size;
	}
}

/**
 * @param {LayoutHandler} handler
 * @param {{ node: LayoutNode, isRoot?: boolean }} box
 * @param {unknown} result - What `layoutNode()` returned.
 * @returns {void}
 * @throws {TypeError} when it is not a layout of the box
 */
function checkNodeResult(handler, { node, isRoot }, result) {
	const hook = `${handler.constructor.name}.layoutNode()`;
	if (typeof result !== "object" || !("fragment" in result)) {
		throw new TypeError(`${hook} must return { fragment, breakToken }, or nothing to leave the box alone`);
	}
	for (const part of [result.fragment, result.breakToken]) {
		if (part && part.node !== node) {
			throw new TypeError(`${hook} must return a fragment and break token for its node`);
		}
	}
	if (isRoot && !result.fragment) throw new TypeError(`${hook} must return a fragment for the root`);
}

/**
 * Record which sizes a handler gave a fragment, so that composition writes them
 * onto the clone.
 *
 * @param {Fragment} fragment
 * @param {{ fragment: Fragment, blockSize: number, inlineSize: number }|null} laidOut -
 *   What `layout()` returned and its sizes at the time, or null when it was not called.
 * @returns {void}
 */
function recordHandlerSize(fragment, laidOut) {
	const { node, blockSize, inlineSize } = fragment;
	const before = fragment === laidOut?.fragment ? laidOut : null;
	if (blockSize !== before?.blockSize) fragment.isBlockSizeSet = true;
	if (inlineSize !== (before?.inlineSize ?? 0)) {
		const { inlineStart, inlineEnd } = node.edges;
		const insets = node.boxSizing === "border-box" ? 0 : inlineStart + inlineEnd;
		fragment.cssInlineSize = Math.max(0, inlineSize - insets);
	}
}

/**
 * Owns the handler instances of one flow. Iteration yields initialized
 * instances in registration order. Reinitializing the registry destroys its
 * previous instances.
 */
export class HandlerRegistry {
	#classes;
	/** @type {Map<typeof LayoutHandler, LayoutHandler>} */
	#prebuilt;
	#context;
	/** @type {LayoutHandler[]} */
	#handlers = [];
	/** @type {CSSStyleSheet|null} */
	#injectedSheet = null;
	#isSuspended = false;
	#isMeasuring = false;
	/** @type {LayoutHandler[]} The handlers that override `layoutNode()`. */
	#nodeHandlers = [];
	/** @type {LayoutChildFunction|null} */
	#runLayout = null;
	/** @type {Set<LayoutNode>} Nodes to place in this fragmentainer when a handler moves them. */
	placedNodes = new Set();

	/**
	 * @param {Array<typeof LayoutHandler | LayoutHandler>} classes - Ordered handler classes or pre-constructed instances.
	 * @param {FlowContext|null} [context] - Passed to every handler's constructor (or assigned on pre-constructed instances).
	 * @throws {TypeError} for an entry that is neither a LayoutHandler subclass nor instance, or a class listed twice
	 */
	constructor(classes, context = null) {
		const { classes: validated, prebuilt } = validateHandlers(classes);
		this.#classes = validated;
		this.#prebuilt = prebuilt;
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
	 * Initialize handler instances with options, consuming any pre-constructed
	 * instances on the first run and creating fresh instances thereafter.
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
			const prebuilt = this.#prebuilt.get(Cls);
			let handler;
			if (prebuilt) {
				this.#prebuilt.delete(Cls);
				prebuilt.context = this.#context;
				handler = prebuilt;
			} else {
				handler = new Cls(this.#context);
			}
			handler.init({ options });
			this.#handlers.push(handler);
		}
		this.#nodeHandlers = this.#handlers
			.filter((handler) => handler.layoutNode !== LayoutHandler.prototype.layoutNode);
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
		for (const handler of this.#prebuilt.values()) {
			handler.destroy();
		}
		this.#prebuilt.clear();
		this.#handlers = [];
		this.#nodeHandlers = [];
		this.#injectedSheet = null;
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
		const isMeasuring = this.#isMeasuring;
		this.#isMeasuring = true;
		try {
			const result = this.#runLayout(child, constraintSpace, breakToken);
			return { fragment: result.fragment, breakToken: result.breakToken };
		} finally {
			this.#isMeasuring = isMeasuring;
		}
	};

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
	 * Tell the handlers that a layout they were passed is not used.
	 *
	 * @param {LayoutNode} node
	 * @returns {void}
	 */
	discardLayout(node) {
		if (!this.#isSuspended && !this.#isMeasuring) this.#discardLayoutFrom(0, node);
	}

	#discardLayoutFrom(start, node) {
		for (let i = start; i < this.#nodeHandlers.length; i++) {
			this.#nodeHandlers[i].discardLayout({ node });
		}
	}

	/**
	 * Run a layout whose boxes are not passed to `layoutNode()`.
	 *
	 * @template T
	 * @param {() => T} run
	 * @returns {T}
	 */
	withoutNodeHandlers(run) {
		const isSuspended = this.#isSuspended;
		this.#isSuspended = true;
		try {
			return run();
		} finally {
			this.#isSuspended = isSuspended;
		}
	}

	/**
	 * Sum every handler's edge reservations, pass each handler the `breakData`
	 * it settled on for the previous fragmentainer, and collect what each one
	 * returned.
	 *
	 * @param {{ node: LayoutNode, constraintSpace: ConstraintSpace, constraints: PageConstraints|RegionConstraints|null, breakToken: BreakToken|null }} input
	 * @param {Map<LayoutHandler, HandlerPlacement>|null} [previousPlacements]
	 * @returns {{ reserved: ReservedBlockEdges, hasPending: boolean, results: Map<LayoutHandler, HandlerPlacement> }}
	 */
	beforeLayout({ node, constraintSpace, constraints, breakToken }, previousPlacements = null) {
		this.#ensureReady();
		const reserved = { blockStart: 0, blockEnd: 0 };
		let hasPending = false;
		const results = new Map();
		for (const handler of this.#handlers) {
			const input = {
				node,
				constraintSpace,
				constraints,
				breakToken,
				breakData: previousPlacements?.get(handler)?.breakData,
				layoutChild: this.#layoutChild,
			};
			const result = handler.beforeLayout(input);
			if (result == null) continue;
			addReserved(reserved, handler, "beforeLayout", result.reserved);
			const pending = Boolean(result.hasPending);
			if (pending) hasPending = true;
			if (result.data !== undefined || result.breakData !== undefined || pending) {
				results.set(handler, { data: result.data, breakData: result.breakData, hasPending: pending, placed: result.placed });
			}
		}
		return { reserved, hasPending, results };
	}

	/**
	 * Pass a box through `layoutNode()` in registration order. The first handler
	 * to return a result decides; those after it see the box only when it calls
	 * `layout()`.
	 *
	 * @param {OfferedBox} box
	 * @param {(box: OfferedBox, constraintSpace: ConstraintSpace) => NodeLayout} run - The engine's own layout of the box.
	 * @returns {NodeLayout|null} Null when every handler left the box alone and it has not been laid out.
	 */
	layoutNode(box, run) {
		if (this.#isSuspended && !this.#isMeasuring) return null;
		// CSS Positioned Layout 3 §2: a fixed box takes no space in what holds it.
		if (!box.isRoot && box.node.position === "fixed") return REMOVED;
		if (this.#isMeasuring) return null;
		this.#ensureReady();
		return this.#layoutNodeFrom(0, box, box.constraintSpace, run);
	}

	#layoutNodeFrom(start, box, constraintSpace, run) {
		for (let i = start; i < this.#nodeHandlers.length; i++) {
			const handler = this.#nodeHandlers[i];
			const input = new NodeInput(box, constraintSpace, this.#layoutChild, (space) =>
				this.#layoutNodeFrom(i + 1, box, space, run) ?? run(box, space),
			);
			let result = null;
			try {
				result = handler.layoutNode(input);
			} catch (error) {
				if (error !== INTERRUPTED) throw error;
			}
			const inner = NodeInput.layoutOf(input);
			if (inner?.isPushed) return inner;
			if (result == null) {
				if (inner) {
					throw new TypeError(`${handler.constructor.name}.layoutNode() called layout() but returned nothing`);
				}
				continue;
			}
			checkNodeResult(handler, box, result);

			const { fragment, breakToken: outgoing = null } = result;
			if (fragment) {
				if (inner && !inner.fragment) this.#discardLayoutFrom(i + 1, box.node);
				recordHandlerSize(fragment, NodeInput.sizeOf(input));
				fragment.breakToken = outgoing;
				return { ...inner, fragment, breakToken: outgoing };
			}
			if (outgoing && this.placedNodes.has(box.node)) {
				if (inner) return inner;
				continue;
			}
			// A later handler left the box out, and this one agrees.
			if (inner && !inner.fragment && !inner.breakToken === !outgoing) return inner;
			if (inner) this.#discardLayoutFrom(i + 1, box.node);
			return { fragment: null, breakToken: outgoing };
		}
		return null;
	}

	/**
	 * Collect all non-null `beforeChildren` descriptors in registration order.
	 *
	 * @param {{ node: LayoutNode, constraintSpace: ConstraintSpace, breakToken: BreakToken|null }} container
	 * @returns {Array<{ child: LayoutNode, constraintSpace?: ConstraintSpace, isRepeated?: boolean, isAtEnd?: boolean }>}
	 */
	beforeChildren({ node, constraintSpace, breakToken }) {
		this.#ensureReady();
		const results = [];
		const input = { node, constraintSpace, breakToken };
		for (const handler of this.#handlers) {
			const result = handler.beforeChildren(input);
			if (result) results.push(result);
		}
		return results;
	}

	/**
	 * Inspect a main-flow attempt with each handler's `beforeLayout()`
	 * data. Returns the summed reservations, the placements to keep if the
	 * attempt settles, and whether a handler asked for another layout.
	 *
	 * @param {{ fragment: Fragment, constraintSpace: ConstraintSpace, constraints: PageConstraints|RegionConstraints|null, breakToken: BreakToken|null }} input
	 * @param {Map<LayoutHandler, HandlerPlacement>|null} [beforeResults]
	 * @returns {{ reserved: ReservedBlockEdges, hasPending: boolean, placements: Map<LayoutHandler, HandlerPlacement>, relayout: boolean }}
	 */
	afterLayout({ fragment, constraintSpace, constraints, breakToken }, beforeResults = null) {
		this.#ensureReady();
		const reserved = { blockStart: 0, blockEnd: 0 };
		let hasPending = false;
		let relayout = false;
		const placements = new Map();
		for (const handler of this.#handlers) {
			const before = beforeResults?.get(handler);
			const input = {
				fragment,
				data: before?.data,
				constraintSpace,
				constraints,
				breakToken,
				layoutChild: this.#layoutChild,
			};
			const result = handler.afterLayout(input);
			addReserved(reserved, handler, "afterLayout", result?.reserved);
			if (result?.relayout) relayout = true;
			const data = result?.data !== undefined ? result.data : before?.data;
			const breakData = result?.breakData !== undefined ? result.breakData : before?.breakData;
			const pending = typeof result?.hasPending === "boolean"
				? result.hasPending
				: Boolean(before?.hasPending);
			if (pending) hasPending = true;
			if (data !== undefined || breakData !== undefined || pending) {
				placements.set(handler, { data, breakData, hasPending: pending, placed: result?.placed ?? before?.placed });
			}
		}
		return { reserved, hasPending, placements, relayout };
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
	 * @param {{ fragments: readonly Fragment[], indexOffset: number, locate: LocateFunction }} input
	 * @returns {void}
	 */
	afterFlow(input) {
		for (const handler of this.#handlers) handler.afterFlow(input);
	}

	/**
	 * Compose handler-owned content into a non-blank `<fragment-container>`.
	 *
	 * @param {{ element: Element, fragment: Fragment, placements: Map<LayoutHandler, HandlerPlacement>|null }} input
	 * @returns {void}
	 */
	renderFragment({ element, fragment, placements }) {
		this.#ensureReady();
		for (const handler of this.#handlers) {
			const entry = placements?.get(handler);
			handler.renderFragment({
				element,
				fragment,
				data: entry?.data,
			});
		}
	}

	/** @returns {boolean} Whether any handler overrides `fragmentConnected()`. */
	get hasFragmentConnected() {
		return this.#handlers.some((handler) => handler.fragmentConnected !== LayoutHandler.prototype.fragmentConnected);
	}

	/**
	 * @param {{ element: Element, fragment: Fragment }} input
	 * @returns {void}
	 */
	fragmentConnected(input) {
		for (const handler of this.#handlers) handler.fragmentConnected(input);
	}

	/**
	 * @param {{ element: Element, fragment: Fragment }} input
	 * @returns {void}
	 */
	afterRender(input) {
		this.#ensureReady();
		for (const handler of this.#handlers) handler.afterRender(input);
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
