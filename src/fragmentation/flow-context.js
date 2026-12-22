import { HandlerRegistry } from "../handlers/registry.js";
import { defaultHandlers } from "../handlers/catalog.js";
import { CloneMap } from "./clone-map.js";
import { HORIZONTAL_AXES, flowAxes } from "../layout/flow-axes.js";

/** @import { FlowAxes } from "../layout/flow-axes.js" */
/** @import { LayoutHandler } from "../handlers/handler.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */
/** @import { Fragmenter } from "./fragmenter.js" */
/** @import { SourceOrder } from "./source-order.js" */

/**
 * Everything a layout tree needs to reach back to the flow that owns it:
 * the flow's handler instances, its clone→source map and its processed
 * stylesheets. Carried on every LayoutNode (see LayoutNode.context) so
 * algorithms and Fragment composition find it without threading it through
 * signatures. Handlers receive it in their constructor.
 *
 * @returns {FlowContext} Flow context
 */
export class FlowContext {
	/**
	 * Test seam: when set, a box served from a node's record is also read
	 * live. A difference indicates a missed cache invalidation.
	 */
	static verifyBoxes = false;

	#layoutPassBudget = 0;
	#principalWritingMode = { writingMode: "horizontal-tb", direction: "ltr" };
	/** @type {CSSStyleSheet[]} */
	#styleSheets = [];
	/** @type {CSSStyleSheet|null} */
	#engineSheet = null;
	/** @type {Map<string, string>} */
	#liveProperties = new Map();
	/** @type {(() => void)|null} */
	#onStyleSheetChange = null;
	/** @type {((name: string, value: string|null) => void)|null} */
	#onLivePropertyChange = null;

	/** @type {HandlerRegistry} */
	handlers;
	/** @type {CloneMap} */
	cloneMap = new CloneMap();
	/** @type {Fragmenter|null} */
	flow;
	/** The pass currently being measured and laid out. */
	layoutPass = 0;
	/**
	 * Restarting layout or rearranging the measurement DOM increments this
	 * counter to invalidate cached styles on layout nodes.
	 */
	styleEpoch = 0;
	/** @type {import("../styles/style-cache.js").StyleCache|null} */
	styleCache = null;
	/**
	 * Cached geometry is valid only for the current layout epoch.
	 */
	layoutEpoch = 0;
	/**
	 * The flow's stylesheets after rule processing, injected sheet included.
	 * Each rule processing assigns a new array, so compare identities to
	 * detect a change. Null until rules are first processed.
	 *
	 * @type {CSSStyleSheet[]|null}
	 */
	styles = null;
	/**
	 * Document order of the source, rebuilt after handlers prepare it and at
	 * each public reflow. Null for a flow over a pre-built layout tree.
	 *
	 * @type {SourceOrder|null}
	 */
	sourceOrder = null;
	/**
	 * Mapping between the flow's logical axes and the physical geometry
	 * measurement reads.
	 *
	 * @type {FlowAxes}
	 */
	axes = HORIZONTAL_AXES;
	/**
	 * Source elements a style rule gives `writing-mode`, set by the
	 * `WritingModes` handler. Layout reads the computed value only for these
	 * and for elements with an inline style; every other element takes its
	 * parent's. When null, every element is read.
	 *
	 * @type {Set<Element>|null}
	 */
	writingModeElements = null;
	/**
	 * Whether any processed rule declares `writing-mode`, `direction` or
	 * `all`, and so can set the principal writing mode. The `WritingModes`
	 * handler sets it; it is true until then.
	 *
	 * @type {boolean}
	 */
	writingModeRules = true;

	/**
	 * @param {object} [options] - Handler classes and owning flow
	 * @param {Array<typeof LayoutHandler>} [options.handlerClasses]
	 *   defaults to the shared catalog (`Fragmenter.handlers`)
	 * @param {Fragmenter|null} [options.flow]
	 * @param {(() => void)|null} [options.onStyleSheetChange]
	 * @param {((name: string, value: string|null) => void)|null} [options.onLivePropertyChange]
	 */
	constructor({
		handlerClasses = defaultHandlers,
		flow = null,
		onStyleSheetChange = null,
		onLivePropertyChange = null,
	} = {}) {
		this.flow = flow;
		this.#onStyleSheetChange = onStyleSheetChange;
		this.#onLivePropertyChange = onLivePropertyChange;
		this.handlers = new HandlerRegistry(handlerClasses, this);
	}

	/**
	 * Include an extra stylesheet in the flow's composite sheet, which holds a
	 * copy of its rules. After changing a sheet, add it again to refresh the
	 * copy; the sheet keeps its place in the order.
	 *
	 * The composite sheet is only rewritten when a fragmentainer is about to be
	 * composed, so a change made after the last one is not picked up until the
	 * next `next()`, `flow()` or `reflow()` composes.
	 *
	 * @param {CSSStyleSheet} sheet
	 * @returns {void}
	 */
	addStyleSheet(sheet) {
		if (!sheet) return;
		if (!this.#styleSheets.includes(sheet)) this.#styleSheets.push(sheet);
		this.#onStyleSheetChange?.();
	}

	/**
	 * Take a stylesheet added with `addStyleSheet()` out of the composite sheet,
	 * from the next composition on. An unknown sheet is ignored.
	 *
	 * @param {CSSStyleSheet} sheet
	 * @returns {void}
	 */
	removeStyleSheet(sheet) {
		const index = this.#styleSheets.indexOf(sheet);
		if (index === -1) return;
		this.#styleSheets.splice(index, 1);
		this.#onStyleSheetChange?.();
	}

	/**
	 * Include the engine's own sheet in the composite sheet, ahead of the ones
	 * from `addStyleSheet()` so that handler rules win. Call it again after
	 * changing the sheet.
	 *
	 * @param {CSSStyleSheet} sheet
	 * @returns {void}
	 */
	setEngineSheet(sheet) {
		this.#engineSheet = sheet;
		this.#onStyleSheetChange?.();
	}

	/**
	 * The engine's sheet and those registered via `addStyleSheet()`, in cascade
	 * order.
	 *
	 * @returns {readonly CSSStyleSheet[]}
	 */
	get styleSheets() {
		return this.#engineSheet ? [this.#engineSheet, ...this.#styleSheets] : this.#styleSheets;
	}

	/**
	 * Set or remove (when `value` is null/undefined) an inline custom property
	 * on every live `<fragment-container>` owned by this flow.
	 *
	 * @param {string} name - CSS custom property name.
	 * @param {string|null|undefined} value
	 * @returns {void}
	 */
	setLiveProperty(name, value) {
		if (value == null) {
			if (!this.#liveProperties.delete(name)) return;
			this.#onLivePropertyChange?.(name, null);
			return;
		}
		const str = String(value);
		if (this.#liveProperties.get(name) === str) return;
		this.#liveProperties.set(name, str);
		this.#onLivePropertyChange?.(name, str);
	}

	/**
	 * Live inline properties currently active for this flow.
	 *
	 * @returns {ReadonlyMap<string, string>}
	 */
	get liveProperties() {
		return this.#liveProperties;
	}

	/**
	 * Clear extra stylesheets and live properties on rebuild or destroy.
	 *
	 * @returns {void}
	 */
	reset() {
		const hadSheets = this.styleSheets.length > 0;
		this.#engineSheet = null;
		this.#styleSheets.length = 0;
		this.#liveProperties.clear();
		if (hadSheets) this.#onStyleSheetChange?.();
	}

	/**
	 * The writing mode and direction of the flow's root, as measurement read
	 * them off the body stand-in: CSS Writing Modes 4 §8 propagates body's
	 * values to the root.
	 *
	 * @returns {{ writingMode: string, direction: string }}
	 */
	get principalWritingMode() {
		return this.#principalWritingMode;
	}

	/** @returns {boolean} The class's `verifyBoxes` */
	get verifyBoxes() {
		return FlowContext.verifyBoxes;
	}

	/**
	 * Record the principal writing mode and derive the flow's axes from it.
	 *
	 * @param {{ writingMode: string, direction: string }} principal - Computed
	 *   `writing-mode` and `direction`
	 * @returns {void}
	 */
	setPrincipalWritingMode({ writingMode, direction }) {
		this.#principalWritingMode = { writingMode, direction };
		this.axes = flowAxes(writingMode, direction);
	}

	/**
	 * Raise the settlement budget to at least `maxPasses`. The largest value
	 * any caller registers wins, and the budget is never lowered: a re-run of
	 * `processRules` walks the same fixed stylesheets, so it can only ask for
	 * what it already asked for.
	 *
	 * @param {number} maxPasses positive integer
	 * @throws {RangeError} if `maxPasses` is not a positive integer
	 */
	registerLayoutPass(maxPasses) {
		if (!Number.isInteger(maxPasses) || maxPasses < 1) {
			throw new RangeError("maxPasses must be a positive integer");
		}
		this.#layoutPassBudget = Math.max(this.#layoutPassBudget, maxPasses);
	}

	/**
	 * The highest pass count registered; 0 means no settlement runs.
	 *
	 * @returns {number}
	 */
	get layoutPassBudget() {
		return this.#layoutPassBudget;
	}
}

/**
 * Give a root node a flow context if its creator did not. Only the
 * flow-less entry points (runLayoutGenerator and Fragment.build called
 * directly) hit this; a flow always sets its own.
 *
 * Duck-typed test nodes have no `hasContext`, so an assigned context
 * lands on them as an own property — recognize that rather than
 * replacing it with a second one.
 *
 * @param {LayoutNode} node
 * @returns {FlowContext}
 */
export function ensureFlowContext(node) {
	if (!node.hasContext && !Object.hasOwn(node, "context")) {
		node.context = new FlowContext();
	}
	return node.context;
}
