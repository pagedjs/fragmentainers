import { setTypedAttribute } from "../styles/typed-attr.js";
import { LayoutHandler } from "../handlers/handler.js";
import { cloneSource, CompositionNode } from "./composition-node.js";

/** @import { CloneMap } from "./clone-map.js" */
/** @import { FixedBox } from "./fixed-boxes.js" */
/** @import { PageConstraints } from "../resolvers/page-resolver.js" */
/** @import { RegionConstraints } from "../resolvers/region-resolver.js" */

/**
 * What a handler returned for one fragmentainer.
 *
 * @typedef {object} FragmentainerPlacement
 * @property {unknown} data - Settled handler data for the fragmentainer
 * @property {Element[]} [placed] - Source elements the handler renders in the fragmentainer
 */

/**
 * A fragmentainer in a fragment tree. It has the fields of a Fragmentainer, with every source
 * node replaced by its index and every handler by its slot.
 *
 * @typedef {object} FragmentainerRecord
 * @property {import("./composition-node.js").CompositionNodeRecord|null} content - Record of the fragmentainer's CompositionNode
 * @property {object[]|null} fixedBoxes - Source indices and offsets. A null blockStart means layout has yet to reach the box.
 * @property {[number, { data?: unknown, placed?: number[] }][]|null} handlerPlacements - Placements by handler slot
 * @property {{ slot: number, fragment: import("./composition-node.js").CompositionNodeRecord }[]|null} flowFragments - Parallel flow content by handler slot
 */

/**
 * One fragmentainer with its content resolved, which composes without the
 * layout tree or the fragmentainers around it.
 *
 * @returns {Fragmentainer} Resolved fragmentainer
 */
export class Fragmentainer {
	/**
	 * What each handler returned for the fragmentainer, by registration slot.
	 * @type {Map<number, FragmentainerPlacement>|null}
	 */
	#handlerPlacements = null;

	constructor() {
		/** Absolute fragmentainer index. */
		this.index = 0;
		/** @type {PageConstraints|RegionConstraints|{contentArea: {inlineSize: number, blockSize: number}}|null} */
		this.constraints = null;
		/**
		 * Value of the CSS `page` counter.
		 * @type {number|null}
		 */
		this.page = null;
		/** @type {number|null} */
		this.pages = null;
		this.isFirst = false;
		this.isLast = false;
		this.isBlank = false;
		/** Block size layout gave the fragmentainer's content, in CSS pixels. */
		this.blockSize = 0;
		/** Whether a blank fragmentainer comes before any of the body. */
		this.beforeBody = false;
		/**
		 * First fragmentainer only: the block-start margin its container renders.
		 * @type {number|null}
		 */
		this.bodyMarginOffset = null;
		/** Block-start space handlers reserved, in CSS pixels. */
		this.reservedBlockStart = 0;
		/**
		 * Block flow direction of the root: `tb`, `rl` or `lr`.
		 * @type {string|null}
		 */
		this.blockFlow = null;
		/** Whether the body's box started in an earlier fragmentainer. */
		this.sliceStart = false;
		/** Whether the body's box goes on to a later fragmentainer. */
		this.sliceEnd = false;
		/** Overflow past the fragmentainer's block size that is not reported, in CSS pixels. */
		this.overflowThreshold = 0;
		/**
		 * The fragmentainer's content, or null when it is blank.
		 * @type {CompositionNode|null}
		 */
		this.content = null;
		/** @type {FixedBox[]|null} */
		this.fixedBoxes = null;
		/**
		 * Parallel content by the registration slot of its handler.
		 * @type {{ slot: number, fragment: CompositionNode }[]|null}
		 */
		this.flowFragments = null;
	}

	/**
	 * Record a handler's resolved render placement for its registration slot.
	 *
	 * @param {number} slot
	 * @param {FragmentainerPlacement} placement
	 * @returns {void}
	 */
	setPlacement(slot, placement) {
		this.#handlerPlacements ??= new Map();
		this.#handlerPlacements.set(slot, placement);
	}

	/**
	 * Produce a serializable record of this fragmentainer with source nodes
	 * replaced by document-order indices. Does not mutate this fragmentainer.
	 *
	 * @param {(node: Node) => number} id
	 * @returns {FragmentainerRecord}
	 */
	toRecord(id) {
		const constraints = this.constraints ? { ...this.constraints } : null;
		if (constraints) {
			// Region elements belong to the document displaying the fragmentainers; matchedRules
			// hold PageRule instances whose positions are in matchedRuleIndices.
			delete constraints.element;
			delete constraints.matchedRules;
		}
		const record = { ...this, constraints: structuredClone(constraints), handlerPlacements: null };
		if (this.content) record.content = this.content.toRecord(id);
		if (this.fixedBoxes) {
			record.fixedBoxes = this.fixedBoxes.map(({ source, blockStart, inlineStart, inlineEnd, direction, isNested }) => ({
				source: id(source),
				blockStart: blockStart === Infinity ? null : blockStart,
				inlineStart,
				inlineEnd,
				direction,
				isNested,
			}));
		}
		if (this.#handlerPlacements) {
			record.handlerPlacements = Array.from(this.#handlerPlacements, ([slot, { data, placed }]) => {
				const placement = {};
				if (data !== undefined) placement.data = copyHandlerData(data, slot);
				if (placed) placement.placed = placed.map(id);
				return [slot, placement];
			});
		}
		if (this.flowFragments) {
			record.flowFragments = this.flowFragments.map(({ slot, fragment }) => ({
				slot,
				fragment: fragment.toRecord(id),
			}));
		}
		return record;
	}

	/**
	 * @param {FragmentainerRecord} record - A fragmentainer from a fragment tree
	 * @param {Node[]} sources - Source nodes by index
	 * @returns {Fragmentainer} Fragmentainer bound to local source nodes
	 */
	static from(record, sources) {
		const { handlerPlacements, ...fields } = record;
		const fragmentainer = Object.assign(new Fragmentainer(), fields);
		if (record.constraints) fragmentainer.constraints = structuredClone(record.constraints);
		if (record.content) fragmentainer.content = CompositionNode.from(record.content, sources);
		if (record.fixedBoxes) {
			fragmentainer.fixedBoxes = record.fixedBoxes.map(({ source, blockStart, ...box }) => ({
				...box, source: sources[source], blockStart: blockStart ?? Infinity,
			}));
		}
		if (handlerPlacements) {
			fragmentainer.#handlerPlacements = new Map();
			for (const [slot, { data, placed }] of handlerPlacements) {
				fragmentainer.#handlerPlacements.set(slot, {
					data: structuredClone(data),
					placed: placed?.map((id) => sources[id]),
				});
			}
		}
		if (record.flowFragments) {
			fragmentainer.flowFragments = record.flowFragments.map(({ slot, fragment }) => ({
				slot, fragment: CompositionNode.from(fragment, sources),
			}));
		}
		return fragmentainer;
	}

	/**
	 * Build the fragmentainer's container and run the render hooks on it.
	 *
	 * @param {CloneMap} cloneMap
	 * @param {object} [options]
	 * @param {Array<object|null>} [options.handlers] - Handlers or render delegates, in registration order
	 * @param {object[]} [options.parallelFlows] - Live compositors in parallel fragment order
	 * @param {Iterable<[string, string]>|null} [options.liveProperties]
	 * @param {((element: Element) => void)|null} [options.onContainerCreated]
	 * @returns {Element} A new fragment-container
	 */
	compose(cloneMap, {
		handlers = [], parallelFlows, liveProperties = null, onContainerCreated = null,
	} = {}) {
		const element = this.#build(cloneMap, liveProperties, onContainerCreated);
		const input = (slot) => ({ element, fragmentainer: this, cloneMap, ...this.#handlerPlacements?.get(slot) });
		if (!this.isBlank) {
			for (const [slot, handler] of handlers.entries()) handler?.renderFragment?.(input(slot));
			for (const [i, { slot, fragment }] of (this.flowFragments ?? []).entries()) {
				const flow = parallelFlows?.[i] ?? resolveFlowDelegate(handlers[slot]);
				flow.compose({ ...input(slot), fragment });
			}
		}
		for (const [slot, handler] of handlers.entries()) handler?.afterRender?.(input(slot));
		if (handlers.some(overridesFragmentConnected)) {
			element.onConnected = () => {
				for (const [slot, handler] of handlers.entries()) handler?.fragmentConnected?.(input(slot));
			};
		}
		return element;
	}

	#build(cloneMap, liveProperties, onContainerCreated) {
		const { contentArea } = this.constraints;
		const el = document.createElement("fragment-container");
		el.fragmentIndex = this.index;
		el.constraints = this.constraints;
		el.namedPage = this.constraints.namedPage ?? null;
		el.dataset.blockFlow = this.blockFlow;
		if (!this.constraints.pageBoxSize) {
			el.style.inlineSize = `${contentArea.inlineSize}px`;
			el.style.blockSize = `${contentArea.blockSize}px`;
		}
		if (liveProperties) {
			for (const [name, value] of liveProperties) el.style.setProperty(name, value);
		}
		onContainerCreated?.(el);
		if (this.isFirst) el.setAttribute("data-first", "");
		if (this.isFirst && this.bodyMarginOffset !== null) {
			setTypedAttribute(el, "data-body-margin-offset", this.bodyMarginOffset);
		}
		if (this.isLast) el.setAttribute("data-last", "");
		if (this.sliceStart) el.setAttribute("data-body-slice-start", "");
		if (this.sliceEnd) el.setAttribute("data-body-slice-end", "");
		if (this.isBlank) {
			el.setAttribute("data-blank-page", "");
			if (this.beforeBody) el.setAttribute("data-before-body", "");
		} else {
			const places = this.content.attributes?.["data-places-children"];
			if (places) el.setAttribute("data-places-children", places);
			el.appendChild(this.content.build(cloneMap));
			el.reservedBlockStart = this.reservedBlockStart;
			if (this.fixedBoxes) composeFixedBoxes(el, this, cloneMap);
		}
		el.expectedBlockSize = contentArea.blockSize;
		el.overflowThreshold = this.overflowThreshold;
		return el;
	}
}

/**
 * Copy render data before the next handler call can change it. JSON.stringify
 * would silently drop values such as undefined or turn a Map into {}.
 *
 * @param {unknown} value
 * @param {number} slot
 * @param {Set<object>} [ancestors] - Shared values are valid unless they form a cycle.
 * @returns {unknown}
 */
function copyHandlerData(value, slot, ancestors = new Set()) {
	if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) {
		return value;
	}
	// A plain object from another window has that window's Object.prototype.
	const prototype = typeof value === "object" ? Object.getPrototypeOf(value) : null;
	const plain = prototype === null || Object.getPrototypeOf(prototype) === null;
	if (typeof value !== "object" || ancestors.has(value) || (!Array.isArray(value) && !plain)) {
		throw new TypeError(`Handler data at slot ${slot} must be JSON-compatible`);
	}
	ancestors.add(value);
	const copy = Array.isArray(value)
		? Array.from(value, (item) => copyHandlerData(item, slot, ancestors))
		: Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyHandlerData(item, slot, ancestors)]));
	ancestors.delete(value);
	return copy;
}

/**
 * Resolve the parallel-flow compositor for a handler or render delegate.
 * Accepts either a delegate with `compose()` or a handler whose `getFlow()`
 * exposes `compose()`.
 *
 * @param {object|null|undefined} handler
 * @returns {{ compose: Function }|null}
 */
export function resolveFlowDelegate(handler) {
	if (typeof handler?.compose === "function") return handler;
	const flow = handler?.getFlow?.();
	return typeof flow?.compose === "function" ? flow : null;
}

/**
 * Whether a handler or render delegate provides its own `fragmentConnected()`.
 *
 * @param {object|null|undefined} handler
 * @returns {boolean}
 */
function overridesFragmentConnected(handler) {
	return typeof handler?.fragmentConnected === "function" &&
		handler.fragmentConnected !== LayoutHandler.prototype.fragmentConnected;
}

/**
 * Add a copy of each fixed box to a composed fragmentainer.
 *
 * @param {Element} fragmentContainer
 * @param {Fragmentainer} fragmentainer
 * @param {CloneMap} cloneMap
 * @returns {void}
 */
function composeFixedBoxes(fragmentContainer, { fixedBoxes, isFirst, bodyMarginOffset }, cloneMap) {
	fragmentContainer.style.setProperty("position", "relative");
	// A fixed box inside inline or monolithic content was cloned with it.
	const sources = new Set(fixedBoxes.map(({ source }) => source));
	for (const el of fixedBoxes.some((box) => box.isNested) ? fragmentContainer.querySelectorAll("*") : []) {
		if (sources.has(cloneMap.get(el))) el.remove();
	}
	// The body margin the fragment container carries is part of the layout offsets.
	const bodyMargin = isFirst ? bodyMarginOffset ?? 0 : 0;
	for (const { source, blockStart, inlineStart, inlineEnd, direction } of fixedBoxes) {
		// Page-sized, so that the copy's insets resolve against the page.
		const frame = document.createElement("div");
		frame.dataset.fixedFrame = "";
		frame.style.setProperty("position", "absolute");
		frame.style.setProperty("inset", "0");
		const container = document.createElement("div");
		container.style.setProperty("block-size", "100%");
		container.style.setProperty("margin-inline", `${inlineStart}px ${inlineEnd}px`);
		container.style.setProperty("direction", direction);
		// The page clips what lies past its end. The spacer is longer than the
		// page so that a negative margin on the copy cannot pull it back in.
		const spacer = document.createElement("div");
		spacer.style.setProperty(
			"block-size",
			blockStart === Infinity ? "200%" : `${blockStart - bodyMargin}px`,
		);
		const clone = cloneSource(source, true);
		cloneMap.trackDeep(clone, source);
		clone.dataset.fixedCopy = "";
		clone.style.setProperty("position", "absolute");
		container.append(spacer, clone);
		frame.append(container);
		fragmentContainer.append(frame);
	}
}
