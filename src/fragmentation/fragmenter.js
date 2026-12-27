import { runLayoutGenerator, getLayoutAlgorithm, layoutNode } from "../layout/layout-driver.js";
import { FragmentationContext } from "./fragmentation-context.js";
import {
	PageResolver,
	findForcedBreakToken,
	resolveForcedBreakValue,
	resolveNextPageBreakBefore,
	requiredPageSide,
	isSideSpecificBreak,
} from "../resolvers/page-resolver.js";
import { RegionResolver } from "../resolvers/region-resolver.js";
import {
	CounterState,
	declaresCounters,
	parseCounterDirective,
	readCounterStyles,
	readPseudoTexts,
	walkFragmentTree,
} from "./counter-state.js";
import { ConstraintSpace, FRAGMENTATION_COLUMN } from "./constraint-space.js";
import { Fragment, cloneWithCanvases, writePseudoTexts } from "./fragment.js";
import { fillSplitBoxes } from "./fill-split-boxes.js";
import "../components/content-measure.js";
import "../components/fragment-container.js";
import { DOMMeasurer } from "../measurement/measure.js";
import { Measurer } from "../measurement/measurer.js";
import { setTargetDevicePixelRatio, UnmeasuredError } from "../measurement/line-box.js";
import { FlowContext } from "./flow-context.js";
import { flowAxes } from "../layout/flow-axes.js";
import { locate } from "./locate.js";
import { BlockBreakToken, isAvoidBreakValue } from "./tokens.js";
import { defaultHandlers } from "../handlers/catalog.js";
import { HandlerList } from "../handlers/handler-list.js";
import { LayoutHandler } from "../handlers/handler.js";
import { UA_DEFAULTS } from "../styles/ua-defaults.js";
import { buildCompositeText, buildUaLayerText, stylesFirstLetter } from "../styles/composite-sheet.js";

// Content that can declare counters without a processed rule.
const INLINE_COUNTERS = "[style*=counter i], style, link";

/** @import { HandlerRegistry } from "../handlers/registry.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */
/** @import { BreakToken } from "./tokens.js" */
/** @import { FlowAxes } from "../layout/flow-axes.js" */

const MAX_ZERO_PROGRESS = 5;

/** Times handlers can have one fragmentainer laid out again. The last layout is kept. */
const MAX_RELAYOUTS = 3;

function breakTokensEqual(left, right) {
	if (left === null || right === null) return left === right;
	return left.equals(right);
}

function counterSnapshotsEqual(left, right, ignored) {
	if (left === null || right === null) return left === right;
	if (left.suspended.size !== right.suspended.size) return false;
	for (const [box, stacks] of left.suspended) {
		const other = right.suspended.get(box);
		if (!other || !counterStacksEqual(stacks, other, ignored)) return false;
	}
	return counterStacksEqual(left.frames, right.frames, ignored);
}

function counterStacksEqual(left, right, ignored) {
	if (left.size !== right.size) return false;
	for (const [name, frames] of left) {
		if (ignored.has(name)) continue;
		const other = right.get(name);
		if (!other || other.length !== frames.length) return false;
		for (let i = 0; i < frames.length; i++) {
			if (frames[i].value !== other[i].value || frames[i].scope !== other[i].scope) return false;
		}
	}
	return true;
}

function hasPendingHandlers(placements) {
	if (!placements) return false;
	for (const entry of placements.values()) {
		if (entry.hasPending) return true;
	}
	return false;
}

// Whether two `breakData` values hold the same content. Handlers usually build
// a new queue for each fragmentainer, so arrays, maps, sets and plain objects
// compare by what is in them. `seen` holds the pairs being compared, for
// objects that refer back to themselves.
function breakDataEqual(left, right, seen = new Map()) {
	if (Object.is(left, right)) return true;
	if (typeof left !== "object" || typeof right !== "object" || !left || !right) return false;
	const prototype = Object.getPrototypeOf(left);
	if (Object.getPrototypeOf(right) !== prototype) return false;
	if (seen.get(left) === right) return true;
	seen.set(left, right);
	if (left instanceof Map || left instanceof Set) return breakDataEqual([...left], [...right], seen);
	if (!Array.isArray(left) && prototype !== Object.prototype && prototype !== null) return false;
	const keys = Object.keys(left);
	return (
		keys.length === Object.keys(right).length &&
		keys.every((key) => Object.hasOwn(right, key) && breakDataEqual(left[key], right[key], seen))
	);
}

// Whether a handler with pending content on the previous fragmentainer took
// some of it up: it returned `data` for this one, and its `breakData` holds
// something else.
function placedPendingContent(previous, placements) {
	if (!previous || !placements) return false;
	for (const [handler, before] of previous) {
		const after = placements.get(handler);
		if (!before.hasPending || !after || after.data === undefined) continue;
		if (!breakDataEqual(before.breakData, after.breakData)) return true;
	}
	return false;
}

function carryoverPlacements(placements) {
	if (!placements) return null;
	let result = null;
	for (const [handler, entry] of placements) {
		if (entry.breakData !== undefined || entry.hasPending) {
			result ??= new Map();
			result.set(handler, {
				data: undefined,
				breakData: entry.breakData,
				hasPending: entry.hasPending,
			});
		}
	}
	return result;
}

function handlerCarryoverEqual(left, right) {
	const leftMap = left ?? null;
	const rightMap = right ?? null;
	if (leftMap === null && rightMap === null) return true;
	let leftCount = 0;
	if (leftMap) {
		for (const [handler, l] of leftMap) {
			if (l.breakData === undefined && !l.hasPending) continue;
			leftCount++;
			const r = rightMap?.get(handler);
			if (!r || l.hasPending !== r.hasPending || !Object.is(l.breakData, r.breakData)) return false;
		}
	}
	let rightCount = 0;
	if (rightMap) {
		for (const r of rightMap.values()) {
			if (r.breakData !== undefined || r.hasPending) rightCount++;
		}
	}
	return leftCount === rightCount;
}

// Whether re-laying a fragmentainer left the state the next one resumes from
// as it was: the resume point and queue of the main flow and of every parallel
// flow, what handlers carry over (`breakData` and `hasPending`), the counters
// and page number, and the count of pushed forced breaks. A fragment that
// matches can be swapped in without re-laying the rest of the flow.
function fragmentOutputsEqual(left, right, privateCounters) {
	if (!breakTokensEqual(left.breakToken, right.breakToken)) return false;
	if (left.pushedBreakMark !== right.pushedBreakMark) return false;
	if (left.page !== right.page) return false;
	if (!counterSnapshotsEqual(left.counterState, right.counterState, privateCounters)) return false;
	if (!handlerCarryoverEqual(left.handlerPlacements, right.handlerPlacements)) return false;
	if (left.flowSnapshots.length !== right.flowSnapshots.length) return false;
	for (let i = 0; i < left.flowSnapshots.length; i++) {
		const leftFlow = left.flowSnapshots[i];
		const rightFlow = right.flowSnapshots[i];
		if (!breakTokensEqual(leftFlow.breakToken, rightFlow.breakToken)) return false;
		if (leftFlow.queue.length !== rightFlow.queue.length) return false;
		if (leftFlow.queue.some((node, index) => node !== rightFlow.queue[index])) return false;
	}
	return true;
}

function tableDataEqual(left, right) {
	if (left === right) return true;
	if (!left || !right || left.inlineSize !== right.inlineSize) return false;
	return (
		left.columnWidths.length === right.columnWidths.length &&
		left.columnWidths.every((width, i) => width === right.columnWidths[i])
	);
}

function spanningCellsEqual(left, right) {
	return (
		left.length === right.length &&
		left.every(
			(cell, i) =>
				cell.node === right[i].node &&
				cell.before === right[i].before &&
				cell.rowSpan === right[i].rowSpan,
		)
	);
}

// Equal on every field Fragment#build and FragmentationContext read.
// Constraints are left out: they are resolved from the fragmentainer index and
// the incoming break token, which the callers have already matched.
function fragmentTreesEqual(left, right) {
	if (
		left.node !== right.node ||
		left.blockSize !== right.blockSize ||
		left.inlineSize !== right.inlineSize ||
		left.blockOffset !== right.blockOffset ||
		left.blockEndFill !== right.blockEndFill ||
		left.isBlank !== right.isBlank ||
		left.isFirst !== right.isFirst ||
		left.isLast !== right.isLast ||
		left.isRepeated !== right.isRepeated ||
		left.truncateMarginBlockStart !== right.truncateMarginBlockStart ||
		left.truncateMarginBlockEnd !== right.truncateMarginBlockEnd ||
		left.needsBlockClip !== right.needsBlockClip ||
		left.hasFixedBlockSize !== right.hasFixedBlockSize ||
		left.collapsedMarginStart !== right.collapsedMarginStart ||
		left.isBlockSizeSet !== right.isBlockSizeSet ||
		left.cssInlineSize !== right.cssInlineSize ||
		left.bodyMarginOffset !== right.bodyMarginOffset ||
		left.reservedBlockStart !== right.reservedBlockStart ||
		left.gridRowStart !== right.gridRowStart ||
		left.gridRowEnd !== right.gridRowEnd
	) {
		return false;
	}
	if (!breakTokensEqual(left.breakToken, right.breakToken)) return false;
	const leftColumns = left.multicolData;
	const rightColumns = right.multicolData;
	if (leftColumns === null || rightColumns === null) {
		if (leftColumns !== rightColumns) return false;
	} else if (
		leftColumns.columnWidth !== rightColumns.columnWidth ||
		leftColumns.columnGap !== rightColumns.columnGap ||
		leftColumns.columnCount !== rightColumns.columnCount ||
		leftColumns.columnHeight !== rightColumns.columnHeight
	) {
		return false;
	}
	if (!tableDataEqual(left.tableData, right.tableData)) return false;
	if (!spanningCellsEqual(left.spanningCells, right.spanningCells)) return false;
	if (left.childFragments.length !== right.childFragments.length) return false;
	return left.childFragments.every((child, i) => fragmentTreesEqual(child, right.childFragments[i]));
}

function handlerPlacementsEqual(left, right) {
	if (left === right) return true;
	const leftSize = left?.size ?? 0;
	const rightSize = right?.size ?? 0;
	if (leftSize !== rightSize) return false;
	if (!left) return true;
	for (const [handler, l] of left) {
		const r = right.get(handler);
		if (!r) return false;
		if (!Object.is(l.data, r.data)) return false;
	}
	return true;
}

// Whether two layouts of one fragmentainer, both passing fragmentOutputsEqual,
// compose the same element.
function fragmentsComposeEqual(left, right) {
	if (!handlerPlacementsEqual(left.handlerPlacements, right.handlerPlacements)) return false;
	const leftFlows = left.flowFragments ?? [];
	const rightFlows = right.flowFragments ?? [];
	if (leftFlows.length !== rightFlows.length) return false;
	for (let i = 0; i < leftFlows.length; i++) {
		const leftFlow = leftFlows[i];
		const rightFlow = rightFlows[i];
		if (leftFlow.flow !== rightFlow.flow) return false;
		if (!breakTokensEqual(leftFlow.breakToken, rightFlow.breakToken)) return false;
		if (!fragmentTreesEqual(leftFlow.fragment, rightFlow.fragment)) return false;
	}
	return fragmentTreesEqual(left, right);
}

// Whether the handler renders content of its own, which can come from state
// that no layout records.
function rendersContent(handler) {
	return handler.renderFragment !== LayoutHandler.prototype.renderFragment;
}

function elementLabel(element) {
	if (!(element instanceof Element)) return String(element);
	const id = element.id ? `#${element.id}` : "";
	return `${element.tagName.toLowerCase()}${id}`;
}

/**
 * Error raised when deferred handlers cannot settle within their pass budget.
 *
 * @returns {LayoutPassLimitError} Layout pass limit error
 */
export class LayoutPassLimitError extends Error {
	/**
	 * @param {number} maxPasses - Exhausted pass budget
	 * @param {LayoutHandler[]} handlers - Handlers whose work is unresolved
	 * @param {Element[]} elements - Elements that remained unsettled
	 * @param {string} [reason] - Replaces the default "exceeded" description
	 */
	constructor(maxPasses, handlers, elements, reason = `Layout pass limit (${maxPasses}) exceeded`) {
		const handlerNames = [...new Set(handlers.map((handler) => handler.constructor.name))];
		const elementNames = [...new Set(elements.map(elementLabel))];
		const details = [handlerNames.join(", "), elementNames.join(", ")].filter(Boolean).join(": ");
		super(`${reason}${details ? `: ${details}` : ""}`);
		this.name = "LayoutPassLimitError";
		this.maxPasses = maxPasses;
		this.handlers = Object.freeze([...handlers]);
		this.elements = Object.freeze([...elements]);
	}
}

/**
 * The constraint space of a fixed-size flow. A missing dimension copies the
 * other, so one size gives a square fragmentainer.
 *
 * @param {{ width?: number, height?: number, inlineSize?: number, blockSize?: number, type?: string }} options
 * @param {FlowAxes} axes - The flow's principal axes
 * @returns {ConstraintSpace}
 */
function fixedConstraintSpace({ width, height, inlineSize, blockSize, type }, axes) {
	const physicalWidth = width || height;
	const physicalHeight = height || width;
	let inline = inlineSize || (axes.isVertical ? physicalHeight : physicalWidth);
	let block = blockSize || (axes.isVertical ? physicalWidth : physicalHeight);
	inline ||= block;
	block ||= inline;
	return new ConstraintSpace({
		availableInlineSize: inline,
		availableBlockSize: block,
		fragmentainerBlockSize: block,
		fragmentationType: type || FRAGMENTATION_COLUMN,
	});
}

function hasPlacedContent({ isRepeated, blockSize, childFragments }) {
	if (isRepeated) return false;
	return childFragments.some(hasPlacedContent) ||
		(blockSize > 0 && !childFragments.some((child) => child.blockSize > 0));
}

/**
 * The first node a handler moved to the next fragmentainer, after the boxes
 * around it that wait for it.
 *
 * @param {BreakToken} token
 * @returns {LayoutNode[]}
 */
function findMovedNodes({ node, isDeferred, childBreakTokens = [] }) {
	for (const child of childBreakTokens) {
		const moved = findMovedNodes(child);
		if (moved.length > 0) return isDeferred ? [node, ...moved] : moved;
	}
	return isDeferred ? [node] : [];
}

const DEFAULT_PRELOAD_TIMEOUT = 10000;

// Combine a caller-supplied AbortSignal with a default timeout signal so
// font/image preloads can't hang indefinitely if a resource never loads.
function preloadSignal({ signal, timeout = DEFAULT_PRELOAD_TIMEOUT } = {}) {
	const signals = [];
	if (signal) signals.push(signal);
	if (timeout > 0) signals.push(AbortSignal.timeout(timeout));
	if (signals.length === 0) return null;
	if (signals.length === 1) return signals[0];
	return AbortSignal.any(signals);
}

// Race a promise against an abort signal. The underlying load isn't
// cancellable; this just lets the caller stop waiting.
function abortable(promise, signal) {
	if (!signal) return promise;
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
		if (signal.aborted) {
			onAbort();
			return;
		}
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(
			(v) => {
				signal.removeEventListener("abort", onAbort);
				resolve(v);
			},
			(e) => {
				signal.removeEventListener("abort", onAbort);
				reject(e);
			},
		);
	});
}

function normalizeFontFamily(family) {
	return family.trim().replace(/^["']|["']$/g, "").toLowerCase();
}

async function loadImage(img, signal) {
	img.removeAttribute("loading");
	if (!img.complete) {
		const loaded = new Promise((resolve) => {
			img.addEventListener("load", resolve, { once: true });
			img.addEventListener("error", resolve, { once: true });
		});
		await abortable(loaded, signal).catch(() => {});
	}
	if (img.complete && img.naturalWidth === 0) img.remove();
}

/**
 * Load an image `<object>` off-screen and set its natural size on the source.
 * Every insertion makes the browser load an object again, at 300x150 until
 * then, so waiting for the source itself would not help. A typed object that
 * fails to load loses its `data` and `type`, which shows its fallback content.
 */
async function loadObject(object, signal) {
	const probe = new Image();
	probe.src = object.getAttribute("data");
	const host = document.createElement("content-measure");
	host.style.inlineSize = "1000px";
	host.injectFragment(probe);
	document.body.append(host);
	await loadImage(probe, signal);
	if (probe.naturalWidth > 0) {
		const { width, height } = probe.getBoundingClientRect();
		object.style.contain = "size";
		object.style.containIntrinsicSize = `${width}px ${height}px`;
		object.style.aspectRatio = `${width} / ${height}`;
		// An SVG with no width of its own fills its container and not its
		// naturalWidth, which is a whole number even for a fractional width.
		if (width - probe.naturalWidth >= 1 && !object.hasAttribute("width")) object.setAttribute("width", "100%");
	} else if (probe.complete && object.type) {
		object.removeAttribute("data");
		object.removeAttribute("type");
	}
	host.remove();
}

/**
 * Walk the layout tree for the deepest DOMLayoutNode whose element
 * contains `target`. Sets `breakBefore = "page"` on it so the next
 * main-flow iteration pushes that block to the next page. Returns
 * true when a push was actually applied.
 *
 * The prior value is recorded in `pushedBreaks` so reflow() can undo
 * pushes that may no longer apply.
 *
 * `target` may be a LayoutNode (with `.element`) or an Element.
 */
function pushBlockAncestorToNextPage(rootNode, target, pushedBreaks) {
	const targetEl = target instanceof Element ? target : (target?.element ?? null);
	if (!targetEl) return false;
	const ancestor = findBlockAncestor(rootNode, targetEl);
	if (!ancestor || ancestor.breakBefore === "page") return false;
	pushedBreaks.push({ node: ancestor, breakBefore: ancestor.breakBefore });
	ancestor.breakBefore = "page";
	return true;
}

function findBlockAncestor(node, targetEl) {
	if (!node) return null;
	for (const child of node.children) {
		const el = child.element;
		if (el && (el === targetEl || el.contains(targetEl))) {
			return findBlockAncestor(child, targetEl) ?? child;
		}
	}
	return null;
}

/**
 * Fragments content across bounded containers — iterates over content,
 * producing one `<fragment-container>` element per fragmentainer.
 *
 * ```js
 * const flow = new Fragmenter(content, { width: 400, height: 600 });
 * for (const el of flow) {
 *     document.body.appendChild(el);
 * }
 * ```
 *
 * Accepts options in priority order:
 * - `constraintSpace` — bypasses `@page` rules
 * - `resolver` — pre-configured PageResolver or RegionResolver
 * - `width` / `height` / `inlineSize` / `blockSize` — a fixed fragmentainer
 *   size in CSS pixels. `width` and `height` are physical; `inlineSize` and
 *   `blockSize` follow the writing mode and override them on their axis.
 * - Otherwise, resolves `@page` rules from the content stylesheets,
 *   defaulting to US Letter.
 *
 * @returns {Fragmenter} Fragmented-flow iterator
 */
export class Fragmenter extends Iterator {
	/** @type {HandlerList} */
	static #handlers = new HandlerList(...defaultHandlers);

	/**
	 * Global handler registry, in execution order. Assigning an array wraps it
	 * in a `HandlerList` so `.register()` and `.unregister()` remain available.
	 *
	 * @type {HandlerList}
	 */
	static get handlers() {
		return Fragmenter.#handlers;
	}

	/** @param {Iterable<typeof LayoutHandler>} value */
	static set handlers(value) {
		Fragmenter.#handlers = value instanceof HandlerList ? value : new HandlerList(...value);
	}

	#flowContext;
	#content;
	#styles;
	#resolver;
	#constraintSpace;
	#fixedSize = false;
	#options;
	// Stepper state (initialized lazily on first next() call)
	#tree = null;
	#measurer = null;
	#measureElement = null;
	#breakToken = null;
	#mainDone = false;
	#fragmentainerIndex = 0;
	#counterState = null;
	// The processed sheets `#countersDeclared` was computed for.
	#counterStyles = null;
	#countersDeclared = true;
	// Whether the content can declare a counter without a processed rule.
	#inlineCounters = true;
	// Whether a stylesheet that reaches the output can style first letters.
	#firstLetterStyled = true;
	#pageCounter = 0;
	#contentStyles = null;
	#isPageBased = false;
	#startIndex = 0;
	#startOffset = 0;
	#prevFragment = null;
	#fragments = [];
	#styleSheet = null;
	#ownsStyleSheet = false;
	#uaLayerSheet = null;
	#compositeRuleIndex = null;
	#compositeDirty = false;
	#compositeText = null;
	#adoptedSheets = [];
	/** @type {WeakRef<Element>[]} */
	#composedContainers = [];
	// Whether handlers have prepared the source and owe it a restoreContent().
	#prepared = false;
	// Whether afterFlow() has fired for the current layout.
	#completed = false;
	#fontDisplayEdits = [];

	// Iterator state
	#context = null;
	#done = false;
	#zeroProgressCount = 0;
	#pushedBreaks = [];
	#initialFlowSnapshots = null;
	// Fragmentainers next() has yielded, composed or not.
	#issued = 0;
	/** Whether measure() laid out the page that next() returns. */
	#isAhead = false;
	// How many of those were yielded before the layout settled.
	#provisional = 0;
	/**
	 * Elements yielded before the layout settled whose pseudo texts can still
	 * change, by fragment position. Held weakly: a page the caller replaced
	 * is not kept alive to be corrected.
	 *
	 * @type {Map<number, { element: WeakRef<Element>, fragment: Fragment }>}
	 */
	#streamed = new Map();
	/** @type {Set<string>|null} */
	#counterStyleNames = null;
	// The processed sheets `#counterStyleNames` was read with.
	#counterStyleSheets = null;
	// Lowest absolute index whose layout the last settlement replaced.
	#changedFrom = null;
	// Settlement failed during iteration, which then yields nothing more.
	#unsettled = false;
	#composition = new AbortController();

	/**
	 * @param {DocumentFragment|Element|LayoutNode} content - Elements are cloned. Layout moves the nodes out of a document fragment.
	 * @param {object} [options]
	 * @param {CSSStyleSheet[]} [options.styles] - Stylesheets. If omitted,
	 *   uses document.adoptedStyleSheets when non-empty, else document.styleSheets.
	 * @param {ConstraintSpace} [options.constraintSpace] - Direct constraint space (bypasses `@page` rules)
	 * @param {PageResolver|RegionResolver} [options.resolver] - Pre-configured resolver
	 * @param {number} [options.width] - Fragmentainer width in CSS px, mapped
	 *   onto the inline or block axis by the principal writing mode
	 * @param {number} [options.height] - Fragmentainer height in CSS px, mapped
	 *   the same way as `width`
	 * @param {number} [options.inlineSize] - Fragmentainer inline size in CSS px;
	 *   overrides the size `width`/`height` give that axis
	 * @param {number} [options.blockSize] - Fragmentainer block size in CSS px;
	 *   overrides the size `width`/`height` give that axis
	 * @param {string} [options.type="column"] - Fixed-size fragmentation defaults to `"column"`.
	 * @param {number} [options.devicePixelRatio] - Target device pixel ratio for line-height rounding.
	 *   At 1, line-height: normal is floored to integers (matching print/PDF).
	 *   Defaults to window.devicePixelRatio.
	 * @param {boolean} [options.emulatePrintPixelRatio=true] - For page-based flows
	 *   in Blink, use DPR 1 for `line-height: normal` and apply the resulting
	 *   rules on screen. Enabled by default.
	 * @param {{ fragmentainerIndex: number, blockOffset: number }} [options.continuation] -
	 *   Resume point handed over by a previous flow: the fragmentainer index to
	 *   number from, and the block offset already consumed within it. Read back
	 *   after layout via the `continuation` getter.
	 * @param {CSSStyleSheet} [options.styleSheet] - Sheet to write the composite
	 *   scoped rules into. The caller adopts it where needed (`document` or any
	 *   `ShadowRoot`). When omitted, the flow creates its own sheet and adopts
	 *   it on `document.adoptedStyleSheets`.
	 * @param {typeof Measurer} [options.measurer] - Measures the content in
	 *   place of the browser. It is given the content itself, and all options.
	 */
	constructor(content, options = {}) {
		super();
		this.#options = options;
		const handlerClasses = HandlerList.resolve(Fragmenter.handlers, options.handlers);
		this.#flowContext = new FlowContext({
			handlerClasses,
			flow: this,
			onStyleSheetChange: () => {
				this.#compositeDirty = true;
			},
			onLivePropertyChange: (name, value) => {
				this.#applyLiveProperty(name, value);
			},
		});
		this.#flowContext.handlers.setLayoutDriver(layoutNode);

		this.#startIndex = options.continuation?.fragmentainerIndex ?? 0;
		this.#startOffset = options.continuation?.blockOffset ?? 0;
		this.#fragmentainerIndex = this.#startIndex;
		this.#pageCounter = this.#startIndex;

		if (options.styleSheet) {
			this.#styleSheet = options.styleSheet;
		}

		// Normalize Element → DocumentFragment (clone into fragment)
		if (!options.measurer && content.nodeType === 1 /* ELEMENT_NODE */) {
			const frag = document.createDocumentFragment();
			frag.appendChild(cloneWithCanvases(content, true));
			this.#content = frag;
		} else {
			this.#content = content;
		}

		// Add lazy loading to images with explicit dimensions so the browser
		// doesn't fetch them eagerly before they're needed for layout.
		// Mock nodes (unit tests) may not implement querySelectorAll.
		if (!options.measurer && typeof this.#content.querySelectorAll === "function") {
			for (const img of this.#content.querySelectorAll("img[width][height]")) {
				img.setAttribute("loading", "lazy");
			}
		}

		if (options.styles) {
			this.#styles = this.#adoptStyles(options.styles);
		} else if (document.adoptedStyleSheets.length > 0) {
			this.#styles = [...document.adoptedStyleSheets];
		} else {
			this.#styles = [...document.styleSheets];
		}

		if (options.constraintSpace) {
			this.#constraintSpace = options.constraintSpace;
			this.#resolver = null;
		} else if (options.resolver) {
			this.#resolver = options.resolver;
		} else if (options.width || options.height || options.inlineSize || options.blockSize) {
			// Resolved once the principal writing mode is read: width and
			// height land on the logical axes it names.
			this.#fixedSize = true;
			this.#resolver = null;
		}
		this.#isPageBased = this.#resolver instanceof PageResolver;
		// Page resolver auto-created in layout() from styles if neither set
	}

	/**
	 * This flow's handler instances. `flow.handlers.get(Cls)` returns the
	 * instance of exactly that class.
	 *
	 * @returns {HandlerRegistry}
	 */
	get handlers() {
		return this.#flowContext.handlers;
	}

	/**
	 * What measures the content: the browser, or an instance of the `measurer`
	 * option.
	 *
	 * @returns {Measurer|null} Null before `preload()` or the first layout, and
	 *   after `destroy()`.
	 */
	get measurer() {
		return this.#measurer;
	}

	/** The zero-based deferred layout pass currently running. */
	get layoutPass() {
		return this.#flowContext.layoutPass;
	}

	/**
	 * Index of the segment that the next call to `next()` will fragment.
	 * Advances before measurement of the new segment, so callers can append
	 * the preceding pages in one batch.
	 *
	 * @returns {number} Zero for an unsegmented source.
	 */
	get segment() {
		return this.#measurer?.segmentFor(this.#breakToken) ?? 0;
	}

	/**
	 * Lay out the next fragmentainer and return an iterator result.
	 *
	 * Returns `{ value: <fragment-container>, done: false }` for each
	 * fragmentainer, and `{ value: undefined, done: true }` when all
	 * content has been placed.
	 *
	 * Each fragmentainer is yielded as soon as it is laid out. Deferred
	 * layout passes run once the last one is laid out, before it is composed,
	 * so the fragmentainers yielded earlier are provisional until then;
	 * `layoutChangedFrom` reports whether settling replaced any of them. The
	 * iteration ends on the settled layout.
	 *
	 * A flow over a pre-built layout tree has no measured content styles
	 * to compose against, so it produces no elements; read its Fragments
	 * off the FragmentationContext that `flow()` returns instead.
	 *
	 * @throws {LayoutPassLimitError} When the deferred passes do not settle
	 *   within the registered budget. The measurer is released and iteration
	 *   is done: later calls yield nothing.
	 * @returns {{ value: Element|undefined, done: boolean }}
	 */
	next() {
		if (this.#unsettled) return { value: undefined, done: true };
		const isAhead = this.#isAhead;
		this.#isAhead = false;
		// Lazy initialization
		if (!this.#done && !isAhead && (!this.#tree || !this.#measureElement)) this.#layout();

		if (isAhead || !this.#done) {
			if (!isAhead) this.#step();
			if (this.#done) {
				this.#provisional = this.#issued;
				this.#changedFrom = null;
				try {
					this.#settle(this.#startIndex);
				} catch (error) {
					this.#unsettled = true;
					throw error;
				}
				this.releaseMeasurer();
				this.#announceCompletion();
			}
		}

		if (this.#issued >= this.#fragments.length) return { value: undefined, done: true };

		// Composition
		let el;
		if (this.#contentStyles) {
			this.#ensureStyleSheet();
			// Settling restarts layout, which drops the context and swaps the
			// fragment array it read from.
			this.#context ??= new FragmentationContext(this.#fragments, this.#contentStyles, {
				start: this.#issued,
				signal: this.#composition.signal,
				handlers: this.#flowContext.handlers,
				indexOffset: this.#startIndex,
				liveProperties: this.#flowContext.liveProperties,
				onContainerCreated: (container) => this.#registerContainer(container),
			});
			el = this.#context.next().value;
			// A compose hook can destroy the flow, which empties the array.
			const fragment = this.#fragments[this.#issued];
			if (!this.#completed && fragment?.pseudoTexts?.size) {
				this.#streamed.set(this.#issued, { element: new WeakRef(el), fragment });
			}
		}
		this.#issued++;

		return { value: el, done: false };
	}

	/**
	 * The first fragmentainer yielded by iteration whose layout the
	 * deferred passes then replaced, as an absolute index. Every fragmentainer
	 * yielded from that index on, before the layout settled, shows a layout
	 * that no longer exists: compose its replacement with
	 * `flow({ start, stop })`, whose range counts from this flow's first
	 * fragmentainer. A layout replaced with every break left in place counts
	 * when its fragments or parallel-flow fragments differ in what composition
	 * reads, or when a handler returned another `data` value. It also counts when the handler that invalidated it
	 * overrides `renderFragment()`. Null while iteration is still laying out,
	 * when settling changed no layout, and when only fragmentainers composed
	 * after settling were affected.
	 *
	 * @returns {number|null}
	 */
	get layoutChangedFrom() {
		const from = this.#changedFrom;
		return from !== null && from < this.#startIndex + this.#provisional ? from : null;
	}

	/**
	 * Iterator protocol cleanup — called when iteration stops early
	 * (breaking out of for...of, Iterator helpers, etc.). Releases the
	 * measurement container without marking the flow done, so iteration
	 * can resume later; destroy() remains the full-teardown path.
	 *
	 * @param {*} [value]
	 * @returns {{ value: *, done: true }}
	 */
	return(value) {
		this.releaseMeasurer();
		return { value, done: true };
	}

	/**
	 * Settle fragmentation and return a lazy iterator over composed elements.
	 *
	 * Use flow() when you need a specific range of elements, or when
	 * you want the full FragmentationContext result. For simple iteration,
	 * use `for (const el of flow)` instead.
	 *
	 * @param {{ start?: number, stop?: number }} [range] - Controls which
	 *   `<fragment-container>` elements are created. Layout always runs to
	 *   completion; start/stop only limits element creation.
	 * @returns {FragmentationContext}
	 */
	flow({ start, stop } = {}) {
		this.#invalidateComposition();
		if (!this.#completed) {
			this.#layout();
			this.#runToEnd();
			this.#provisional = 0;
			this.#settle(this.#startIndex);
			this.releaseMeasurer();
			this.#announceCompletion();
		}
		this.#issued = this.#fragments.length;
		this.#ensureStyleSheet();

		return new FragmentationContext([...this.#fragments], this.#contentStyles, {
			start,
			stop,
			signal: this.#composition.signal,
			handlers: this.#flowContext.handlers,
			indexOffset: this.#startIndex,
			liveProperties: this.#flowContext.liveProperties,
			onContainerCreated: (container) => this.#registerContainer(container),
		});
	}

	/**
	 * Resume layout at the break token preceding `fromIndex` and return a
	 * new `FragmentationContext`.
	 *
	 * @param {number} [fromIndex=0] - Fragmentainer index to restart from. Absolute,
	 *   so on a flow started from a continuation it is offset by the start index.
	 *   Ignored when the layout tree has been rebuilt since those fragments were
	 *   produced: the flow then restarts from the beginning.
	 * @param {Object} [options]
	 * @param {boolean} [options.rebuild=false] - Rebuild the layout tree from source DOM
	 * @returns {FragmentationContext}
	 */
	reflow(fromIndex = 0, { rebuild = false } = {}) {
		this.#flowContext.layoutPass = 0;
		// Author edits since the last index land in source order.
		this.#measurer?.indexSource();
		const { position, previous } = this.#restartLayout(fromIndex, { rebuild });
		this.#runToEnd();
		this.#provisional = 0;
		this.#settle(this.#startIndex + position);
		this.#issued = this.#fragments.length;
		const fragments = this.#fragments.slice(position);
		const prev = position > 0 ? this.#fragments[position - 1] : previous;
		this.releaseMeasurer();
		this.#announceCompletion();
		this.#ensureStyleSheet();

		return new FragmentationContext(fragments, this.#contentStyles, {
			signal: this.#composition.signal,
			previous: prev,
			handlers: this.#flowContext.handlers,
			indexOffset: this.#startIndex + position,
			liveProperties: this.#flowContext.liveProperties,
			onContainerCreated: (container) => this.#registerContainer(container),
		});
	}

	#runToEnd() {
		this.#isAhead = false;
		while (!this.#done) this.#step();
		this.#setTotalPages();
	}

	// `#restartLayout` truncates `#fragments` in place, so a hook holding the
	// live array would watch it shrink mid-pass.
	#passContext(pass, fromIndex) {
		// Handlers look for elements on every fragmentainer.
		this.#measurer?.restore();
		const fragments = [...this.#fragments];
		return {
			pass,
			fromIndex,
			indexOffset: this.#startIndex,
			fragments,
			locate: (element) => locate(fragments, element, { indexOffset: this.#startIndex }),
		};
	}

	/**
	 * Fire afterFlow() once for the settled layout. Callers run it only at
	 * the public entry points, after settlement, so speculative stepping and
	 * revalidation never announce a layout that may still change.
	 */
	#announceCompletion() {
		if (this.#completed || !this.#done) return;
		this.#completed = true;
		const fragments = [...this.#fragments];
		for (const [position, { element, fragment }] of this.#streamed) {
			const container = element.deref();
			const settled = fragments[position];
			if (!container || !settled || settled === fragment) continue;
			writePseudoTexts(container, settled.pseudoTexts, this.#flowContext.cloneMap);
			// Parallel flows, whose fragments were laid out with this one.
			for (const flow of settled.flowFragments ?? []) {
				writePseudoTexts(container, flow.fragment.pseudoTexts, this.#flowContext.cloneMap);
			}
		}
		this.#streamed.clear();
		const indexOffset = this.#startIndex;
		this.#flowContext.handlers.afterFlow({
			fragments,
			indexOffset,
			locate: (element) => locate(fragments, element, { indexOffset }),
		});
	}

	// Failure: the measurer is released here, since the entry point's own
	// release after settling is skipped.
	#settle(fromIndex) {
		try {
			this.#settleLayout(fromIndex);
		} catch (error) {
			this.releaseMeasurer();
			throw error;
		}
	}

	#settleLayout(initialFromIndex) {
		if (this.#flowContext.layoutPassBudget === 0) return;

		let pass = this.#flowContext.layoutPass;
		let fromIndex = initialFromIndex;
		let rebuilt = false;
		while (true) {
			// A rebuild re-runs processRules, which can raise the budget.
			const budget = this.#flowContext.layoutPassBudget;
			const context = this.#passContext(pass, fromIndex);
			const changes = this.#flowContext.handlers.afterLayoutPass(context);
			const rebuilders = [];
			const invalidations = [];
			const invalidatedBy = new Map();
			for (const { handler, result } of changes) {
				if (result.rebuild === true) rebuilders.push(handler);
				if (Array.isArray(result.invalidate) && result.invalidate.length > 0) {
					invalidations.push(...result.invalidate);
					invalidatedBy.set(handler, result.invalidate);
				}
			}
			// The fresh handlers of a rebuild may only invalidate, so every
			// request at exhaustion belongs to a live instance.
			if (rebuilt && rebuilders.length > 0) {
				throw new LayoutPassLimitError(budget, rebuilders, [], "Layout rebuild requested after a rebuild");
			}
			if (rebuilders.length === 0 && invalidations.length === 0) return;

			if (pass >= budget) {
				if (rebuilders.length > 0) throw new LayoutPassLimitError(budget, rebuilders, invalidations);
				const unresolved = this.#flowContext.handlers.onPassLimit([...invalidatedBy.keys()], context);
				if (unresolved.length === 0) return;
				throw new LayoutPassLimitError(
					budget,
					unresolved,
					unresolved.flatMap((handler) => invalidatedBy.get(handler)),
				);
			}

			pass++;
			this.#flowContext.layoutPass = pass;
			if (rebuilders.length > 0) {
				rebuilt = true;
				fromIndex = this.#startIndex;
				this.#changedFrom = fromIndex;
				this.#restartLayout(fromIndex, { rebuild: true });
				this.#runToEnd();
				continue;
			}

			const indices = new Set();
			for (const [handler, elements] of invalidatedBy) {
				const composes = rendersContent(handler);
				for (const element of elements) {
					for (const { index } of context.locate(element)) {
						indices.add(index);
						if (composes) this.#markChanged(index);
					}
				}
			}
			if (indices.size === 0) return;
			const ordered = [...indices].sort((left, right) => left - right);
			fromIndex = ordered[0];
			this.#revalidateFragments(ordered);
		}
	}

	#markChanged(index) {
		this.#changedFrom = Math.min(this.#changedFrom ?? Infinity, index);
	}

	#revalidateFragments(indices) {
		const fragments = [...this.#fragments];
		let pushedBreaks = [...this.#pushedBreaks];

		for (const absoluteIndex of indices) {
			const position = absoluteIndex - this.#startIndex;
			if (position < 0 || position >= fragments.length) continue;

			this.#restoreFullState(fragments, pushedBreaks);
			this.#restartLayout(absoluteIndex);
			if (this.#done) continue;
			const oldFragment = fragments[position];
			const candidate = this.#step();

			if (!fragmentOutputsEqual(candidate, oldFragment, this.#flowContext.privateCounters)) {
				this.#markChanged(absoluteIndex);
				this.#runToEnd();
				return;
			}
			if (!fragmentsComposeEqual(candidate, oldFragment)) {
				this.#markChanged(absoluteIndex);
			}

			fragments[position] = candidate;
			pushedBreaks = [
				...this.#pushedBreaks,
				...pushedBreaks.slice(oldFragment.pushedBreakMark),
			];
		}

		this.#restoreFullState(fragments, pushedBreaks);
	}

	/**
	 * Point the stepper at the fragment after `prev`. `#fragments` must
	 * already hold exactly the retained fragments: the resume index and the
	 * main-flow completion flag are read off it, while the break token,
	 * counters and parallel-flow snapshots come from `prev`.
	 *
	 * `#done` is left at the shared term — main flow finished with nothing
	 * pending in a parallel flow — for the caller to widen.
	 *
	 * @param {Fragment|null} prev — the last retained
	 *   fragment, or null when resuming from the start of the flow
	 */
	#resumeFrom(prev) {
		this.#breakToken = prev?.breakToken ?? null;
		this.#prevFragment = prev;
		this.#fragmentainerIndex = this.#startIndex + this.#fragments.length;
		this.#counterState = new CounterState();
		if (prev?.counterState) this.#counterState.restore(prev.counterState);
		this.#pageCounter = prev?.page ?? this.#startIndex;

		const snapshots = prev?.flowSnapshots ?? this.#initialFlowSnapshots;
		if (snapshots) {
			const flows = this.#flowContext.handlers.getFlows();
			for (let i = 0; i < flows.length; i++) flows[i].restore(snapshots[i]);
		}

		this.#mainDone = this.#fragments.some(
			(fragment) => !fragment.isBlank && fragment.breakToken === null,
		);
		const pendingFlow = this.#flowContext.handlers
			.getFlows()
			.some((flow) => flow.hasPending);
		const pendingHandler = hasPendingHandlers(prev?.handlerPlacements ?? null);
		this.#done = this.#mainDone && !pendingFlow && !pendingHandler;
		this.#zeroProgressCount = 0;
	}

	#restoreFullState(fragments, pushedBreaks) {
		for (let i = this.#pushedBreaks.length - 1; i >= 0; i--) {
			const { node, breakBefore } = this.#pushedBreaks[i];
			node.breakBefore = breakBefore;
		}
		for (const { node } of pushedBreaks) node.breakBefore = "page";
		this.#pushedBreaks = [...pushedBreaks];
		this.#fragments = [...fragments];

		const last = this.#fragments.at(-1) ?? null;
		this.#resumeFrom(last);
		// A retained last fragment ends the flow even when a parallel flow
		// still carries a break token.
		if (last?.isLast) this.#done = true;
		this.#setTotalPages();
	}

	#restartLayout(fromIndex, { rebuild = false, retree = false } = {}) {
		this.#invalidateComposition();
		this.#completed = false;
		this.#isAhead = false;
		// Source styles may have been edited since the last layout, inline
		// counter declarations included.
		this.#flowContext.styleEpoch++;
		this.#flowContext.layoutEpoch++;
		this.#inlineCounters = true;
		this.#counterStyles = null;
		if (rebuild) {
			if (this.#initialFlowSnapshots) {
				const flows = this.#flowContext.handlers.getFlows();
				for (let i = 0; i < flows.length; i++) {
					flows[i].restore(this.#initialFlowSnapshots[i]);
				}
			}
			// Release, reassemble and restore; #layout then replaces the
			// handlers with fresh instances that prepare the source again.
			this.releaseMeasurer();
			this.#restoreSource();
			this.#composedContainers.length = 0;
			this.#flowContext.reset();
			this.#tree = null;
			this.#initialFlowSnapshots = null;
			this.#layout(true);
		} else if (retree || !this.#tree || !this.#measureElement) {
			// Setting up or reattaching the measurer builds the style cache.
			this.#layout(retree);
		} else {
			// The cache an attached measurer holds was built from the sheets
			// before any edit this restart is meant to pick up.
			this.#measurer.refreshStyleCache();
		}

		const requested = Math.min(
			Math.max(fromIndex - this.#startIndex, 0),
			this.#fragments.length,
		);
		const position =
			requested === 0 || this.#fragments[requested - 1]?.node === this.#tree ? requested : 0;
		const prev = position > 0 ? this.#fragments[position - 1] : null;

		this.#unwindPushedBreaks(prev?.pushedBreakMark ?? 0);
		const resumePoint = this.#fragments[position]?.resumePoint ?? prev?.resumePoint ?? null;
		this.#fragments.length = position;

		this.#resumeFrom(prev);
		if (this.#measurer.arrange(this.#breakToken, this.#tree)) this.#compositeDirty = true;
		this.#measurer.rewind(resumePoint);
		this.#context = null;
		return { position, previous: prev };
	}

	#unwindPushedBreaks(mark) {
		for (let i = this.#pushedBreaks.length - 1; i >= mark; i--) {
			const { node, breakBefore } = this.#pushedBreaks[i];
			node.breakBefore = breakBefore;
		}
		this.#pushedBreaks.length = mark;
	}

	/**
	 * The resume point for a flow picking up where this one stopped:
	 * the fragmentainer index to continue numbering from and the block
	 * offset already consumed within it. Rolls to the next index when
	 * the last fragment filled the fragmentainer.
	 *
	 * Meaningful once layout has run; before that it echoes the incoming
	 * continuation.
	 *
	 * @returns {{ fragmentainerIndex: number, blockOffset: number }}
	 */
	get continuation() {
		const fragments = this.#fragments;
		if (fragments.length === 0) {
			return { fragmentainerIndex: this.#startIndex, blockOffset: this.#startOffset };
		}

		const last = fragments[fragments.length - 1];
		const lastIndex = this.#startIndex + fragments.length - 1;
		const lastOffset = last.blockSize + (fragments.length === 1 ? this.#startOffset : 0);
		// A resolver reports the fragmentainer's own size through the
		// fragment's constraints. Without one, the per-fragment constraints
		// are synthesized from the available size, which the start offset
		// has already reduced — so read the fragmentainer size directly.
		const fragmentainerBlockSize =
			(this.#resolver
				? last.constraints?.contentArea?.blockSize
				: this.#constraintSpace?.fragmentainerBlockSize) ?? 0;

		const filled = lastOffset >= fragmentainerBlockSize;
		return {
			fragmentainerIndex: filled ? lastIndex + 1 : lastIndex,
			blockOffset: filled ? 0 : lastOffset,
		};
	}

	/**
	 * A snapshot of the Fragments laid out so far, in fragmentainer order.
	 *
	 * Iteration is one-shot — the stepper is exhausted once a `for...of`
	 * finishes — so this is how a caller reads the layout result (block
	 * sizes, break tokens, constraints) back afterwards.
	 *
	 * A `<fragment-container>`'s `fragmentIndex` is relative to its own
	 * context, so indexing this array with one is valid only for a context
	 * covering the whole flow — not for the slice a `reflow` returns.
	 *
	 * @returns {Fragment[]}
	 */
	get fragments() {
		return [...this.#fragments];
	}

	/**
	 * Shared iteration step for next()/flow()/reflow(): lay out the next
	 * fragment, track completion state, apply the zero-progress guard,
	 * and advance the measurer's segment.
	 *
	 * Main-flow completion (#mainDone) is tracked separately from overall
	 * completion (#done) because parallel flows may emit additional pages
	 * to drain their carryover.
	 *
	 * @returns {Fragment}
	 */
	#step() {
		// Capture the handler-prepared baseline before either a normal or blank
		// first fragmentainer advances a parallel flow.
		if (this.#initialFlowSnapshots === null) {
			this.#initialFlowSnapshots = this.#flowContext.handlers
				.getFlows()
				.map((flow) => flow.snapshot());
		}
		const previous = {
			placements: this.#prevFragment?.handlerPlacements ?? null,
			breakToken: this.#breakToken,
			mainDone: this.#mainDone,
		};
		const fragment = this.#nextFragment();
		// Store the settled output state used to resume the following fragment.
		fragment.flowSnapshots = this.#flowContext.handlers
			.getFlows()
			.map((flow) => flow.snapshot());
		fragment.pushedBreakMark = this.#pushedBreaks.length;

		if (this.#startIndex === 0 && !fragment.isBlank && !previous.mainDone && previous.breakToken === null) {
			fragment.isFirst = true;
		}

		// Blank pages skip layout, so their break token says nothing
		// about main-flow progress.
		if (fragment.breakToken === null && !fragment.isBlank) {
			this.#mainDone = true;
		}

		const pendingFlow = this.#flowContext.handlers.getFlows().some((flow) => flow.hasPending);
		const pendingHandler = hasPendingHandlers(fragment.handlerPlacements);
		const isFinished =
			fragment.breakToken === null && !pendingFlow && !pendingHandler && !fragment.isBlank;

		// Zero-progress guard. Blank pages leave the count as it is.
		if (isFinished || this.#madeProgress(fragment, previous)) {
			this.#zeroProgressCount = 0;
		} else if (!fragment.isBlank) {
			this.#zeroProgressCount++;
		}
		const isStuck = this.#zeroProgressCount >= MAX_ZERO_PROGRESS;
		if (isStuck) {
			console.warn(
				`Fragmenter: stopped after ${MAX_ZERO_PROGRESS} consecutive zero-progress fragmentainers`,
			);
		}

		if (isFinished || isStuck) {
			this.#done = true;
			fragment.isLast = true;
		}
		this.#setTotalPages();

		return fragment;
	}

	/**
	 * Whether a fragmentainer placed content of the main flow, of a parallel
	 * flow or from a handler's pending queue.
	 *
	 * @param {Fragment} fragment
	 * @param {object} previous - Where the flow stood before this fragmentainer
	 * @param {Map|null} previous.placements
	 * @param {BlockBreakToken|null} previous.breakToken
	 * @param {boolean} previous.mainDone
	 * @returns {boolean}
	 */
	#madeProgress(fragment, previous) {
		if (fragment.isBlank) return false;
		if (!previous.mainDone) {
			if (fragment.breakToken === null) return true;
			// This includes overflow continuing past a box's block-end (CSS
			// Fragmentation §2.1), which adds no extent to the box itself.
			if (hasPlacedContent(fragment)) return true;
			// Layout resumes past a forced break. Main content held back by a full
			// reservation passes the incoming token on.
			const forced = findForcedBreakToken(fragment.breakToken);
			if (forced && forced !== findForcedBreakToken(previous.breakToken)) return true;
		}
		if (fragment.flowFragments?.some((flow) => hasPlacedContent(flow.fragment))) return true;
		return placedPendingContent(previous.placements, fragment.handlerPlacements);
	}

	#advancePageCounter(fragment, constraints) {
		if (!this.#isPageBased || !(this.#resolver instanceof PageResolver)) return;

		for (const entry of parseCounterDirective(constraints.counterReset, 0)) {
			if (entry.name === "page") this.#pageCounter = entry.value;
		}

		if (constraints.counterIncrement === null) {
			this.#pageCounter++;
		} else {
			for (const entry of parseCounterDirective(constraints.counterIncrement, 1)) {
				if (entry.name === "page") this.#pageCounter += entry.value;
			}
		}

		fragment.page = this.#pageCounter;
	}

	#setTotalPages() {
		if (!this.#done || !this.#isPageBased) return;
		const total = this.#startIndex + this.#fragments.length;
		for (const fragment of this.#fragments) fragment.pages = total;
	}

	/**
	 * Lay out one fragmentainer with iterative post-layout adjustment.
	 *
	 * After content layout, handlers inspect it in afterLayout().
	 * If the reservations they ask for differ from what was used, layout is
	 * re-run with the updated constraint space. This repeats until the
	 * reservations stabilise or the iteration limit is reached.
	 */
	#layoutFragmentainer(rootNode, constraintSpace, constraints, breakToken, canRelayout) {
		const RootAlgoClass = getLayoutAlgorithm(rootNode);

		const { handlers } = this.#flowContext;
		handlers.placedNodes.clear();
		const mainDone = this.#mainDone;
		const hookToken = mainDone ? BlockBreakToken.createComplete(rootNode) : breakToken;
		const previousPlacements = this.#prevFragment?.handlerPlacements ?? null;
		const beforeResult = handlers.beforeLayout(
			{ node: rootNode, constraintSpace, constraints, breakToken: hookToken },
			previousPlacements,
		);
		const { blockStart: reservedBlockStart, blockEnd: reservedBlockEnd } = beforeResult.reserved;

		let iterationLimit = 3;
		const pushedBreakMark = this.#pushedBreaks.length;
		const flows = handlers.getFlows();
		const flowSnapshots = flows.map((flow) => flow.snapshot());
		const flowReservations = flows.map(() => 0);
		const reservationHistory = flows.map(() => new Set());
		const flowLimits = flows.map(() => Infinity);
		const conservativeReservations = flows.map(() => false);
		const flowFragments = flows.map(() => null);
		const flowInputTokens = flows.map(() => null);
		let postReservedStart = 0;
		let postReservedEnd = 0;
		let appliedBlockStart = 0;
		// Set when reservations left the flows of a trailing fragmentainer no room.
		let flowsIgnoreReserved = false;
		let reservationCut = 1;
		let afterResult = null;
		let result;
		let mainLimit = Infinity;
		let blockEnd = 0;
		const pushFlowAnchor = (flow, anchor) => {
			const limit = flow.getBreak({ fragment: result.fragment, anchor, breakToken });
			if (limit != null) {
				if (limit <= 0 || limit >= mainLimit || limit >= result.fragment.blockSize) return false;
				mainLimit = limit;
				return true;
			}
			return pushBlockAncestorToNextPage(rootNode, anchor, this.#pushedBreaks);
		};

		for (let iter = 0; iter <= iterationLimit; iter++) {
			// Roll every flow back to its page-start state so repeated passes
			// don't re-lay settled flows against already-advanced queues and tokens.
			if (iter > 0) {
				for (let i = 0; i < flows.length; i++) {
					flows[i].restore(flowSnapshots[i]);
					flowFragments[i] = null;
					flowInputTokens[i] = null;
				}
			}
			const flowTotal = flowReservations.reduce((s, n) => s + n, 0);
			const totalReservedStart = reservedBlockStart + postReservedStart;
			appliedBlockStart = totalReservedStart;
			const totalReservedEnd = reservedBlockEnd + postReservedEnd + flowTotal;
			let adjustedSpace = constraintSpace;
			if (totalReservedStart > 0 || totalReservedEnd > 0 || mainLimit < Infinity) {
				adjustedSpace = new ConstraintSpace({
					availableInlineSize: constraintSpace.availableInlineSize,
					availableBlockSize:
						Math.min(mainLimit, constraintSpace.availableBlockSize - totalReservedStart - totalReservedEnd),
					fragmentainerBlockSize: constraintSpace.fragmentainerBlockSize - totalReservedEnd,
					blockOffsetInFragmentainer:
						constraintSpace.blockOffsetInFragmentainer + totalReservedStart,
					fragmentationType: constraintSpace.fragmentationType,
					reservedBlockStart: totalReservedStart,
					reservedBlockEnd: totalReservedEnd,
				});
				// The content is composed below the block-start reservation with the
				// body margin still collapsed into its first child's.
				if (totalReservedStart > 0) {
					adjustedSpace.bodyMarginBlockStart = constraintSpace.bodyMarginBlockStart;
				}
				adjustedSpace.isFullyReserved =
					totalReservedStart + reservedBlockEnd + postReservedEnd >= constraintSpace.availableBlockSize;
			}

			blockEnd = adjustedSpace.fragmentainerBlockSize + flowTotal;

			const layoutRoot = () => {
				const run = (box, space) => runLayoutGenerator(new RootAlgoClass(rootNode, space, breakToken));
				const root = { node: rootNode, constraintSpace: adjustedSpace, breakToken, isRoot: true };
				return handlers.layoutNode(root, run) ?? run(root, adjustedSpace);
			};
			if (mainDone) {
				const emptyFragment = new Fragment(rootNode, 0);
				emptyFragment.inlineSize = adjustedSpace.availableInlineSize;
				const empty = { fragment: emptyFragment, breakToken: null };
				const root = { node: rootNode, constraintSpace: adjustedSpace, breakToken: hookToken, isRoot: true };
				result = handlers.layoutNode(root, () => empty) ?? empty;
			} else {
				const { pushedFloats, removedFloats } = this.#flowContext;
				pushedFloats.clear();
				removedFloats.clear();
				// Retry if text on this page was measured beside a float that is not on it.
				for (let hidden = -1; hidden !== pushedFloats.size + removedFloats.size;) {
					hidden = pushedFloats.size + removedFloats.size;
					if (hidden > 0) this.#measurer.hideFloats([...pushedFloats, ...removedFloats]);
					result = layoutRoot();
				}
				this.#measurer.showFloats();
				if (result.breakToken) result.breakToken.followsRemovedFloat = removedFloats.size > 0;
				if (this.#measurer.extendPastLookahead(result.fragment, breakToken, rootNode)) {
					this.#compositeDirty = true;
					return this.#layoutFragmentainer(rootNode, constraintSpace, constraints, breakToken, canRelayout);
				}
			}

			afterResult = handlers.afterLayout(
				{ fragment: result.fragment, constraintSpace, constraints, breakToken: hookToken },
				beforeResult.results,
			);
			if (afterResult.relayout && canRelayout) {
				this.#unwindPushedBreaks(pushedBreakMark);
				return { relayout: true };
			}
			const { blockStart: postStart, blockEnd: postEnd } = afterResult.reserved;
			const handlerReserved = flowsIgnoreReserved
				? 0
				: reservedBlockStart + reservedBlockEnd + postStart + postEnd;

			let flowsSettled = true;
			let pushedForward = false;
			for (let i = 0; i < flows.length; i++) {
				const flow = flows[i];
				let maxBlockSize = Math.min(
					flow.getMaxBlockSize({ constraintSpace, breakToken: hookToken }),
					flowLimits[i],
				);
				if (iter === iterationLimit) {
					maxBlockSize = Math.min(maxBlockSize, Math.max(0, constraintSpace.availableBlockSize -
						handlerReserved - result.fragment.blockSize -
						(flowTotal - flowReservations[i])));
				}
				const save = flow.snapshot();
				// On drainage pages (main done, flow has carry-over) we don't
				// re-extract bodies — the flow queue already holds the in-progress
				// item, and re-extracting would re-enqueue completed bodies from
				// earlier pages.
				if (!mainDone) {
					const { children, pushForward } = flow.extractChildren({
						fragment: result.fragment,
						breakToken,
						maxBlockSize,
					});
					for (const el of pushForward) {
						if (pushFlowAnchor(flow, el)) {
							iterationLimit++;
							pushedForward = true;
						}
					}
					if (pushedForward) {
						flowsSettled = false;
						break;
					}
					flow.enqueue(children);
				}
				const queued = flow.snapshot();
				let flowResult = flow.layoutFragmentainer(flow.getLayoutSpace({ constraintSpace, maxBlockSize }));

				const retryAtAnchor = (candidate) => {
					const rejected = candidate.rejectedNode ?? candidate.breakToken?.childBreakTokens
						.find((token) => isAvoidBreakValue(token.node.breakInside))?.node;
					if (!rejected || !pushFlowAnchor(flow, flow.getAnchor({ child: rejected }))) return false;
					flow.restore(save);
					pushedForward = true;
					flowsSettled = false;
					iterationLimit++;
					return true;
				};
				if (retryAtAnchor(flowResult)) continue;

				let needed = flow.getReservation({ fragment: flowResult.fragment });
				let fitsRemainingSpace = false;
				const actualRemaining = Math.max(0, constraintSpace.availableBlockSize -
					handlerReserved - result.fragment.blockSize -
					(flowTotal - flowReservations[i]));
				if (needed > actualRemaining && (needed <= flowReservations[i] || iter === iterationLimit)) {
					flow.restore(queued);
					flowResult = flow.layoutFragmentainer(
						flow.getLayoutSpace({ constraintSpace, maxBlockSize: Math.min(maxBlockSize, actualRemaining) }),
					);
					if (retryAtAnchor(flowResult)) continue;
					needed = flow.getReservation({ fragment: flowResult.fragment });
					if (needed > actualRemaining && result.fragment.blockSize > 0) {
						flow.restore(queued);
						flowResult = flow.layoutFragmentainer(flow.getLayoutSpace({ constraintSpace, maxBlockSize: 0 }));
						needed = 0;
					}
					fitsRemainingSpace = needed <= actualRemaining;
				}
				if (needed > flowReservations[i] && reservationHistory[i].has(needed)) {
					const completePrefix = flowResult.fragment.childFragments
						.filter((child) => !child.breakToken)
						.map((child) => child.blockOffset + child.blockSize + needed - flowResult.fragment.blockSize)
						.findLast((end) => end > flowReservations[i] && end < Math.min(maxBlockSize, needed));
					if (completePrefix !== undefined) {
						flowLimits[i] = completePrefix;
						flowReservations[i] = completePrefix;
						reservationHistory[i].add(completePrefix);
						iterationLimit += 2;
						flow.restore(save);
						flowsSettled = false;
						continue;
					}
					const remaining = Math.max(0, constraintSpace.availableBlockSize -
						handlerReserved - result.fragment.blockSize -
						(flowTotal - flowReservations[i]));
					const full = flow.snapshot();
					flow.restore(queued);
					const bounded = flow.layoutFragmentainer(
						flow.getLayoutSpace({ constraintSpace, maxBlockSize: Math.min(maxBlockSize, remaining) }),
					);
					if (retryAtAnchor(bounded)) continue;
					const boundedReservation = flow.getReservation({ fragment: bounded.fragment });
					if (!bounded.rejectedNode && bounded.fragment.blockSize > 0 && boundedReservation <= remaining) {
						flowResult = bounded;
						needed = boundedReservation;
						fitsRemainingSpace = true;
					} else {
						flow.restore(full);
						conservativeReservations[i] = true;
					}
				}
				const fitsReservation = needed <= flowReservations[i] &&
					(conservativeReservations[i] || iter === iterationLimit);
				if (iter < iterationLimit && needed !== flowReservations[i] && !fitsRemainingSpace && !fitsReservation) {
					flow.restore(save);
					reservationHistory[i].add(needed);
					flowReservations[i] = needed;
					flowsSettled = false;
					continue;
				}
				flowFragments[i] = flowResult.fragment;
				flowInputTokens[i] = flowResult.inputBreakToken;
			}

			const settled =
				flowsSettled &&
				!pushedForward &&
				postStart === postReservedStart &&
				postEnd === postReservedEnd;
			postReservedStart = postStart;
			postReservedEnd = postEnd;
			// No main-flow content is left to bring the reservations down, so a
			// flow they shut out here would be shut out of every later fragmentainer
			// too. It is laid out over them instead.
			if (
				(settled || iter === iterationLimit) &&
				mainDone &&
				handlerReserved > 0 &&
				!hasPendingHandlers(previousPlacements) &&
				flows.some((flow) => flow.hasPending) &&
				!flowFragments.some((fragment) => fragment && hasPlacedContent(fragment))
			) {
				flowsIgnoreReserved = true;
				iterationLimit = iter + 3;
				flowReservations.fill(0);
				flowLimits.fill(Infinity);
				for (const history of reservationHistory) history.clear();
				continue;
			}
			if (
				(settled || iter === iterationLimit) &&
				result.breakToken &&
				!adjustedSpace.isFullyReserved &&
				!hasPlacedContent(result.fragment) &&
				!flowFragments.some((fragment) => fragment && hasPlacedContent(fragment)) &&
				!placedPendingContent(previousPlacements, afterResult.placements)
			) {
				const moved = findMovedNodes(result.breakToken).filter((node) => !handlers.placedNodes.has(node));
				if (moved.length > 0) {
					for (const node of moved) handlers.placedNodes.add(node);
					iterationLimit = iter + 3;
					continue;
				}
			}
			// A flow starts in the room its anchor leaves and continues on the next
			// fragmentainer.
			if (
				(settled || iter === iterationLimit) &&
				!mainDone &&
				flowTotal > 0 &&
				(reservationCut > 1 || !hasPlacedContent(result.fragment)) &&
				!flowFragments.some((fragment) => fragment && hasPlacedContent(fragment))
			) {
				for (let i = 0; i < flows.length; i++) {
					flowReservations[i] = Math.max(0, flowReservations[i] - reservationCut);
				}
				reservationCut *= 2;
				iterationLimit = iter + 1;
				continue;
			}
			if (settled) break;
		}

		if (afterResult?.placements.size > 0) {
			result.fragment.handlerPlacements = afterResult.placements;
		}
		result.fragment.reservedBlockStart = flowsIgnoreReserved ? 0 : appliedBlockStart;

		const settledFlows = [];
		for (let i = 0; i < flows.length; i++) {
			const fragment = flowFragments[i];
			if (!fragment) continue;
			settledFlows.push({
				flow: flows[i],
				fragment,
				breakToken: flowInputTokens[i],
			});
			blockEnd -= flows[i].getReservation({ fragment });
		}
		fillSplitBoxes(result.fragment, blockEnd);
		if (settledFlows.length > 0) {
			result.fragment.flowFragments = settledFlows;
		}

		return result;
	}

	/**
	 * Lay out the next fragmentainer and return its Fragment.
	 * Handles blank page insertion, constraint resolution, and counter state.
	 *
	 * @returns {Fragment}
	 */
	#nextFragment() {
		// Defer geometry reads until applyConstraintSpace() sets the page width.
		// This lets the browser lay out the new segment and any pages the
		// caller appended between steps in one pass.
		if (this.#breakToken && this.#measurer.arrange(this.#breakToken, this.#tree)) {
			// Handler sheets can change between segments. Updating the document
			// sheet before composition would force another layout.
			this.#compositeDirty = true;
		}

		// Check if a side-specific break requires a blank page before layout.
		// Only resolvers that number page sides can answer this; a region
		// resolver has no left or right page. Once the main flow is done its break
		// token is null, which the lookup would read as the start of the flow.
		if (!this.#mainDone && this.#resolver?.isLeftPage) {
			let sideValue = resolveForcedBreakValue(this.#breakToken);
			if (!isSideSpecificBreak(sideValue)) {
				const nextBreakBefore = resolveNextPageBreakBefore(this.#tree, this.#breakToken);
				if (isSideSpecificBreak(nextBreakBefore)) {
					sideValue = nextBreakBefore;
				} else {
					sideValue = null;
				}
			}
			const side = requiredPageSide(sideValue, this.#resolver.pageProgression);
			if (side !== null) {
				const isLeft = this.#resolver.isLeftPage(this.#fragmentainerIndex);
				const currentSide = isLeft ? "left" : "right";
				if (currentSide !== side) {
					// Wrong side — emit a blank page without running layout
					const blankConstraints = this.#resolver.resolve(
						this.#fragmentainerIndex,
						this.#tree,
						this.#breakToken,
						true,
					);
					const blankFragment = new Fragment(this.#tree, 0);
					blankFragment.isBlank = true;
					blankFragment.constraints = blankConstraints;
					blankFragment.breakToken = this.#breakToken;
					blankFragment.handlerPlacements = carryoverPlacements(this.#prevFragment?.handlerPlacements ?? null);
					this.#advancePageCounter(blankFragment, blankConstraints);
					if (!this.#counterState.isEmpty()) {
						blankFragment.counterState = this.#counterState.snapshot();
					}
					this.#prevFragment = blankFragment;
					this.#fragmentainerIndex++;
					this.#fragments.push(blankFragment);
					return blankFragment;
				}
			}
		}

		// Resolve constraint space for this fragmentainer
		let constraintSpace;
		let constraints = null;

		if (this.#resolver) {
			constraints = this.#resolver.resolve(this.#fragmentainerIndex, this.#tree, this.#breakToken);
			constraintSpace = constraints.toConstraintSpace();
		} else {
			constraintSpace = this.#constraintSpace;
		}

		// Resuming mid-fragmentainer: the first one this flow produces starts
		// where the handover left off, and has that much less room.
		if (this.#fragmentainerIndex === this.#startIndex && this.#startOffset > 0) {
			constraintSpace = new ConstraintSpace({
				availableInlineSize: constraintSpace.availableInlineSize,
				availableBlockSize: constraintSpace.fragmentainerBlockSize - this.#startOffset,
				fragmentainerBlockSize: constraintSpace.fragmentainerBlockSize,
				blockOffsetInFragmentainer: this.#startOffset,
				fragmentationType: constraintSpace.fragmentationType,
				isNewFormattingContext: constraintSpace.isNewFormattingContext,
			});
		}

		// First page: carry the body margin. Copy first — a caller-supplied
		// space may be reused for another run. CSS2 §8.3.1: block-start padding
		// or border keeps it from collapsing with the first child's margin, so
		// it is plain space above the body instead.
		const bodyMargin = this.#breakToken ? 0 : this.#tree.marginBlockStart;
		if (bodyMargin) {
			constraintSpace = Object.assign(new ConstraintSpace(), constraintSpace);
			if (this.#tree.paddingBlockStart || this.#tree.borderBlockStart) {
				constraintSpace.availableBlockSize -= bodyMargin;
				constraintSpace.blockOffsetInFragmentainer += bodyMargin;
			} else {
				constraintSpace.bodyMarginBlockStart = bodyMargin;
			}
			constraintSpace.fragmentainerContentStart = bodyMargin;
		}

		for (const flow of this.#flowContext.handlers.getFlows()) {
			flow.prepareFragmentainer({ constraintSpace, constraints });
		}

		// Sync DOM measurement container
		this.#measurer.applyConstraintSpace(constraintSpace, {
			skipFlows: true,
			breakToken: this.#breakToken,
			counters: this.#prevFragment?.counterState ?? null,
		});

		// Layout this fragmentainer
		let result;
		for (let relayout = 0; ; relayout++) {
			result = this.#layoutFragmentainer(
				this.#tree,
				constraintSpace,
				constraints,
				this.#breakToken,
				relayout < MAX_RELAYOUTS,
			);
			if (!result.relayout) break;
			if (this.#mainDone) continue;
			this.#flowContext.styleEpoch++;
			this.#measurer.applyConstraintSpace(constraintSpace, {
				skipFlows: true,
				isChanged: true,
				breakToken: this.#breakToken,
				counters: this.#prevFragment?.counterState ?? null,
			});
		}
		if (constraints) {
			result.fragment.constraints = constraints;
		} else {
			result.fragment.constraints = {
				contentArea: {
					inlineSize: constraintSpace.availableInlineSize,
					blockSize: constraintSpace.availableBlockSize,
				},
			};
		}
		this.#advancePageCounter(result.fragment, result.fragment.constraints);

		// Counter state accumulation
		const prevBT = this.#prevFragment?.breakToken ?? null;
		const pseudos = this.#hasLivePseudos() ? this.#pseudoTextReader() : null;
		if (pseudos || !this.#counterState.isEmpty() || this.#mayDeclareCounters()) {
			walkFragmentTree(result.fragment, prevBT, this.#counterState, this.#measurer?.contentRoot ?? null,
				result.fragment.constraints.pageBoxSize ? ({ reset, set, increment }) => {
					for (const entry of reset) this.#pageCounter = entry.value;
					for (const entry of set) this.#pageCounter = entry.value;
					for (const entry of increment) this.#pageCounter += entry.value;
				} : null, pseudos, this.#measurer);
		}
		if (pseudos) {
			result.fragment.pseudoTexts = pseudos.texts;
			for (const { fragment, breakToken } of result.fragment.flowFragments ?? []) {
				fragment.pseudoTexts = new Map();
				readPseudoTexts(fragment, breakToken, { ...pseudos, texts: fragment.pseudoTexts }, this.#measurer);
			}
		}
		if (result.fragment.constraints.pageBoxSize) result.fragment.page = this.#pageCounter;
		if (!this.#counterState.isEmpty()) {
			result.fragment.counterState = this.#counterState.snapshot();
		}

		// Advance state
		result.fragment.resumePoint = this.#measurer.resumePoint;
		this.#breakToken = result.breakToken;
		this.#prevFragment = result.fragment;
		this.#fragmentainerIndex++;
		this.#fragments.push(result.fragment);

		return result.fragment;
	}

	/**
	 * Initialize layout tree and measurement state.
	 * Called lazily on first next() call. Can also be called explicitly
	 * to force re-initialization (e.g. after structural DOM changes).
	 *
	 * Forcing it once layout has begun rebuilds the layout tree over the
	 * current source, without preparing it again for handlers, and discards
	 * every fragment laid out so far, since their break tokens name nodes of
	 * the old tree. Layout and iteration start again from the first
	 * fragmentainer; contexts from earlier calls stop composing.
	 *
	 * @param {boolean} [forceUpdate=false] - Force re-initialization
	 * @returns {void}
	 */
	layout(forceUpdate = false) {
		if (forceUpdate && this.#tree) {
			this.#restartLayout(this.#startIndex, { retree: true });
			this.#issued = 0;
			return;
		}
		this.#layout(forceUpdate);
	}

	/**
	 * The constraint space measurement is set up against, so the setup reflow
	 * lays out at the real inline size instead of the contained 0px host size
	 * and the first fragmentainer forces no second one. An explicit space is
	 * exact. A page resolver's space for the start index is a forecast: the
	 * tree that names the first page does not exist yet, so a named first page
	 * of another size is corrected by #nextFragment at the cost of the reflow
	 * the seed otherwise saves. Region and custom resolvers are not consulted:
	 * their resolve() may read the document or need fragmentainers that exist
	 * only once layout runs.
	 *
	 * @returns {ConstraintSpace|null}
	 */
	#seedConstraintSpace() {
		if (this.#constraintSpace) return this.#constraintSpace;
		if (this.#resolver instanceof PageResolver) {
			return this.#resolver.resolve(this.#startIndex, null, null).toConstraintSpace();
		}
		return null;
	}

	/**
	 * Map the flow's fragmentainer sizes through its principal axes, once
	 * they are known: the resolver's rect and page-box reads, and the fixed
	 * `width`/`height` options. A page resolver also gets the root element's.
	 */
	#adoptFlowAxes() {
		const { axes } = this.#flowContext;
		if (this.#resolver instanceof PageResolver || this.#resolver instanceof RegionResolver) {
			this.#resolver.axes = axes;
		}
		if (this.#resolver instanceof PageResolver) {
			const { writingMode, direction } = getComputedStyle(document.documentElement);
			this.#resolver.rootAxes = flowAxes(writingMode, direction);
		}
		if (this.#fixedSize) this.#constraintSpace = fixedConstraintSpace(this.#options, axes);
	}

	/**
	 * Create the measurer, and have the handlers read the styles and change the
	 * content. Runs once until the source is restored.
	 */
	#prepare() {
		if (this.#prepared) return;
		const content = this.#content;
		const styles = this.#styles;
		// For page-based flows, prepend UA defaults (body margin)
		// so the slot matches the browser's body element.
		this.#isPageBased =
			this.#resolver instanceof PageResolver ||
			(!this.#resolver && !this.#constraintSpace && !this.#fixedSize);
		const layoutStyles = this.#isPageBased ? [UA_DEFAULTS, ...styles] : styles;
		// Set target devicePixelRatio before handlers init and measurement.
		// Explicit option overrides window.devicePixelRatio.
		if (this.#options.devicePixelRatio != null) {
			setTargetDevicePixelRatio(this.#options.devicePixelRatio);
		}
		this.#flowContext.handlers.init({ ...this.#options, isPageBased: this.#isPageBased });
		this.#flowContext.cloneMap.clear();
		// Auto-create resolver from @page rules in styles if neither set
		if (!this.#resolver && !this.#constraintSpace && !this.#fixedSize) {
			this.#resolver = PageResolver.fromStyleSheets(styles);
		}
		// Read before the handlers move content to flows of their own.
		this.#inlineCounters = content.querySelector(INLINE_COUNTERS) !== null;
		this.#counterStyles = null;
		this.#counterStyleNames = null;
		this.#firstLetterStyled =
			content.querySelector("style, link") !== null ||
			stylesFirstLetter([...styles, ...document.styleSheets, ...document.adoptedStyleSheets]);
		const ContentMeasurer = this.#options.measurer ?? DOMMeasurer;
		this.#measurer = new ContentMeasurer(content, layoutStyles, this.#flowContext, {
			...this.#options,
			inheritWritingMode: !this.#isPageBased,
			isPageBased: this.#isPageBased,
			emulatePrintPixelRatio: this.#options.emulatePrintPixelRatio ?? true,
		});
		this.#prepared = true;
		this.#measurer.prepare();
	}

	/**
	 * Internal sync initialization.
	 */
	#layout(forceUpdate = false) {
		if (this.#tree && this.#measureElement && !forceUpdate) return;
		const content = this.#content;

		if (this.#tree && !this.#measureElement) {
			// Measurer was released — reattach it without rebuilding the tree.
			// The tree's DOMLayoutNode wrappers still reference the same
			// element objects; moving them back into the measurer restores
			// live measurement capability.
			this.#measurer.reattach(this.#seedConstraintSpace());
			this.#measureElement = { applyConstraintSpace: () => {} };
			this.#contentStyles = this.#measurer.getContentStyles();
			if (forceUpdate) {
				this.#measurer.indexSource();
				this.#tree = this.#measurer.createRoot();
			} else {
				const { initialChildren } = this.#measurer;
				if (initialChildren) this.#tree.setChildren(initialChildren);
			}
			return;
		}

		if (this.#measureElement) {
			// Rebuild the layout tree over the attached measurer, whose current
			// arrangement it starts from. #measureElement is only a stub.
			this.#measurer.indexSource();
			this.#measurer.refreshStyleCache();
			this.#tree = this.#measurer.createRoot();
		} else if (
			this.#options.measurer ||
			(typeof DocumentFragment !== "undefined" && content instanceof DocumentFragment)
		) {
			this.#prepare();
			this.#measurer.setup(() => {
				this.#adoptFlowAxes();
				return this.#seedConstraintSpace();
			});

			this.#tree = this.#measurer.createRoot();
			this.#measureElement = { applyConstraintSpace: () => {} };
			this.#contentStyles = this.#measurer.getContentStyles();
			this.#compositeDirty = true;
		} else {
			// A pre-built layout tree (createFragments, unit tests). There is
			// nothing to measure, and nothing to compose.
			this.#measurer = new Measurer(content, this.#styles, this.#flowContext);
			this.#tree = this.#measurer.createRoot();
			// No principal writing mode is read, so the resolver keeps the axes
			// its caller gave it.
			if (this.#fixedSize) {
				this.#constraintSpace = fixedConstraintSpace(this.#options, this.#flowContext.axes);
			}
			this.#measureElement = { applyConstraintSpace: () => {} };
		}

		this.#counterState = new CounterState();
	}

	/**
	 * Lay out the next page, for synchronous next() to compose. Pages at the
	 * same width within a measured segment need no frame request, unless one
	 * breaks at a line whose offset the frame did not expect to be needed, or
	 * a float moves past its end.
	 *
	 * @param {{ signal?: AbortSignal, timeout?: number }} [options]
	 * @returns {Promise<void>}
	 */
	async measure(options = {}) {
		if (this.#done || this.#isAhead) return;
		options.signal?.throwIfAborted();
		this.#prepare();
		if (!this.#measurer.measure) throw new Error("The measurer does not support explicit measurement");
		if (!this.#tree) this.#adoptFlowAxes();
		const root = this.#tree ?? this.#measurer.createRoot();
		options = { ...options, counters: this.#prevFragment?.counterState ?? null };
		// Measuring a box can show that content inside it names another page.
		while (await this.#measurer.measure(this.#breakToken, { ...options, ...this.#forecast(root) }));

		if (!this.#tree || !this.#measureElement) this.#layout();
		const mark = this.#pushedBreaks.length;
		const zeroProgressCount = this.#zeroProgressCount;
		while (!this.#isAhead) {
			try {
				this.#step();
				this.#isAhead = true;
			} catch (error) {
				if (!(error instanceof UnmeasuredError)) throw error;
				this.#unwindPushedBreaks(mark);
				this.#resumeFrom(this.#prevFragment);
				this.#zeroProgressCount = zeroProgressCount;
				await this.#measurer.measure(this.#breakToken, { ...options, ...this.#forecast(root), ...error.request });
			}
		}
	}

	/**
	 * What to measure the next pages against: the spaces of the next page and
	 * the one after it, and a function giving those of the segment that starts
	 * at a box. Whether that segment starts on a left or a right page is not
	 * known yet, so it gets the space of one of each.
	 */
	#forecast(root) {
		const resolver = this.#resolver;
		const resolve = (offset, token) => this.#constraintSpace ??
			resolver.resolve(this.#fragmentainerIndex + offset, root, token).toConstraintSpace();
		const following = (offset, token) => resolve(resolver instanceof PageResolver ? offset : 0, token);
		return {
			spaces: [resolve(0, this.#breakToken), following(1, this.#breakToken)],
			spacesFrom: (box) => {
				const token = new BlockBreakToken(root);
				token.childBreakTokens = [BlockBreakToken.createBreakBefore(box)];
				return [following(1, token), following(2, token)];
			},
		};
	}

	/**
	 * Measure each page before consuming it with the synchronous iterator.
	 *
	 * @returns {AsyncGenerator<Element>}
	 */
	async *[Symbol.asyncIterator]() {
		for (;;) {
			if (this.#options.measurer?.prototype.measure) await this.measure();
			const { done, value } = this.next();
			if (done) return;
			yield value;
		}
	}

	/**
	 * Preload fonts and images before layout.
	 *
	 * Optional — call before iterating if you need fonts and images
	 * to be fully loaded for accurate measurement. The handlers prepare the
	 * content first, so what they add to it is loaded too, and they do not see
	 * changes made to it after this call.
	 *
	 * @param {{ signal?: AbortSignal, timeout?: number }} [options] - The timeout defaults to 10,000 ms. Pass `0` to disable it.
	 * @returns {Promise<void>}
	 */
	async preload(options = {}) {
		if (this.#options.measurer) {
			this.#prepare();
			return this.#measurer.load(options);
		}
		this.#adoptContent();
		this.#prepare();
		await Promise.all([this.preloadFonts(options), this.preloadImages(options)]);
	}

	/**
	 * Preload fonts declared in the content stylesheets.
	 * Loads the `document.fonts` faces of the families the content stylesheets
	 * use, so they load without needing the measurer in the DOM, and sets
	 * `font-display: block` on their `@font-face` rules until `destroy()`.
	 *
	 * @param {{ signal?: AbortSignal, timeout?: number }} [options] - See `preload()`.
	 * @returns {Promise<string[]>} Font family names.
	 */
	preloadFonts(options = {}) {
		const styles = this.#prepared ? this.#measurer.styles : this.#styles;
		const families = new Set();
		const addFamilies = (value) => {
			if (!value) return;
			for (const part of value.split(",")) {
				const family = normalizeFontFamily(part);
				if (family) families.add(family);
			}
		};
		for (const sheet of styles) {
			let rules;
			try {
				rules = sheet.cssRules;
			} catch {
				continue;
			}
			for (const rule of rules) {
				if (rule instanceof CSSFontFaceRule) {
					// The content sheets apply to the document, so each rule already has a
					// CSS-connected face in document.fonts, loaded below. That face resolves
					// src against the sheet's URL; a FontFace built from the serialized src
					// would resolve it against the document.
					const family = rule.style.getPropertyValue("font-family");
					if (!family) continue;
					addFamilies(family);
					const fontDisplay = rule.style.getPropertyValue("font-display");
					try {
						rule.style.setProperty("font-display", "block");
					} catch {
						// Firefox: the descriptors of an @font-face rule are read-only.
						continue;
					}
					this.#fontDisplayEdits.push({ style: rule.style, fontDisplay });
				} else if (rule.style) {
					addFamilies(rule.style.getPropertyValue("font-family"));
				}
			}
		}

		const signal = preloadSignal(options);
		const promises = [];
		document.fonts.forEach((fontFace) => {
			if (fontFace.status !== "loaded" && families.has(normalizeFontFamily(fontFace.family))) {
				promises.push(
					abortable(fontFace.load(), signal).then(
						() => fontFace.family,
						() => fontFace.family,
					),
				);
			}
		});
		return Promise.all(promises);
	}

	/** Images load only in the document of the page, not in that of a template. */
	#adoptContent() {
		if (this.#content.ownerDocument === document) return;
		const fragment = document.createDocumentFragment();
		fragment.append(this.#content);
		this.#content = fragment;
	}

	/**
	 * For images missing a `width` or `height` attribute, a load error removes
	 * the image from the flow, while a timeout or abort leaves it in place.
	 * An image `<object>` missing either one gets its natural size, or shows its
	 * fallback content on a load error.
	 *
	 * @param {{ signal?: AbortSignal, timeout?: number }} [options] - See `preload()`.
	 * @returns {Promise<void[]>}
	 */
	preloadImages(options = {}) {
		this.#adoptContent();
		const images = this.#content.querySelectorAll("img:not([width][height])");
		const signal = preloadSignal(options);
		const promises = [];
		for (const img of images) {
			if (img.complete && img.naturalWidth > 0) continue;
			promises.push(loadImage(img, signal));
		}
		for (const object of this.#content.querySelectorAll(
			'object[data]:is([type^="image/"], :not([type])):not([width][height])',
		)) {
			promises.push(loadObject(object, signal));
		}
		return Promise.all(promises);
	}

	/**
	 * Release the measurement container, moving content back to a
	 * detached DocumentFragment. The measurer is removed from the DOM
	 * but the source elements remain accessible.
	 *
	 * If `reflow()` is called later, `layout()` recreates the measurer
	 * from the saved fragment.
	 */
	releaseMeasurer() {
		if (!this.#measurer) return;
		if (this.#measurer.isActive) {
			for (const flow of this.#flowContext.handlers.getFlows()) {
				flow.releaseMeasurement();
			}
		}
		const result = this.#measurer.release();
		this.#content = result.content;
		this.#measureElement = null;
	}

	// Undo handler and engine preparation on the reassembled source.
	#restoreSource() {
		if (!this.#prepared) return;
		this.#prepared = false;
		this.#flowContext.handlers.restoreContent({ content: this.#content });
		this.#measurer.restoreContent({ content: this.#content });
	}

	/**
	 * The content root for source DOM access.
	 *
	 * @returns {Element|DocumentFragment|LayoutNode}
	 */
	get contentRoot() {
		if (this.#measurer?.contentRoot) {
			return this.#measurer.contentRoot;
		}
		return this.#content;
	}

	/**
	 * Invalidate unfinished contexts and release the resources owned by this flow.
	 */
	destroy() {
		this.#invalidateComposition();
		this.#done = true;
		this.#isAhead = false;
		this.releaseMeasurer();
		this.#restoreSource();
		this.#measurer?.destroy();
		this.#measurer = null;
		this.#flowContext.handlers.destroy();
		this.#flowContext.reset();
		this.#composedContainers.length = 0;
		this.#teardownStyleSheet();

		// Restore in reverse so repeated preloads unwind to the original value
		for (let i = this.#fontDisplayEdits.length - 1; i >= 0; i--) {
			const { style, fontDisplay } = this.#fontDisplayEdits[i];
			if (fontDisplay) {
				style.setProperty("font-display", fontDisplay);
			} else {
				style.removeProperty("font-display");
			}
		}
		this.#fontDisplayEdits.length = 0;

		if (this.#adoptedSheets.length > 0) {
			document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
				(sheet) => !this.#adoptedSheets.includes(sheet),
			);
			this.#adoptedSheets.length = 0;
		}

		// Release retained layout state so a destroyed flow doesn't pin fragment
		// trees and the layout node graph in memory.
		this.#fragments = [];
		this.#streamed.clear();
		this.#tree = null;
		this.#prevFragment = null;
		this.#context = null;
		this.#completed = false;
	}

	#invalidateComposition() {
		this.#composition.abort(new DOMException("Layout was replaced or destroyed", "AbortError"));
		this.#composition = new AbortController();
		this.#context = null;
	}

	/**
	 * Normalize styles into an array, and adopt any CSSStyleSheet entries that
	 * aren't already on adopted.
	 *
	 * @param {CSSStyleSheet|CSSStyleSheet[]} styles
	 * @returns {CSSStyleSheet[]}
	 */
	#adoptStyles(styles) {
		const sheets = Array.isArray(styles) ? styles : [styles];
		for (const sheet of sheets) {
			if (sheet instanceof CSSStyleSheet) {
				if (!document.adoptedStyleSheets.includes(sheet)) {
					document.adoptedStyleSheets.push(sheet);
					this.#adoptedSheets.push(sheet);
				}
			} else if (sheet instanceof CSSRule) {
				const parent = sheet.parentStyleSheet;
				if (parent && !document.adoptedStyleSheets.includes(parent)) {
					document.adoptedStyleSheets.push(parent);
					this.#adoptedSheets.push(parent);
				}
			}
		}
		return sheets;
	}

	/** @returns {boolean} Whether a materialized pseudo can hold content only its own pseudo resolves. */
	#hasLivePseudos() {
		return this.#measurer?.hasLiveContent ?? false;
	}

	/** @returns {import("./counter-state.js").PseudoTextReader} Reader for the fragmentainer being laid out. */
	#pseudoTextReader() {
		const { styles } = this.#flowContext;
		if (!this.#counterStyleNames || styles !== this.#counterStyleSheets) {
			this.#counterStyleSheets = styles;
			this.#counterStyleNames = readCounterStyles([
				...(styles ?? []), ...document.styleSheets, ...document.adoptedStyleSheets,
			]);
		}
		return {
			texts: new Map(),
			earlierText: (pseudo) =>
				this.#fragments.findLast((fragment) => fragment.pseudoTexts?.has(pseudo))?.pseudoTexts.get(pseudo),
			counterStyles: this.#counterStyleNames,
		};
	}

	/**
	 * Whether an element can carry a counter operation: a processed rule, an
	 * inline style or a stylesheet inside the content declares one. Without
	 * one the counter walk changes nothing.
	 *
	 * @returns {boolean}
	 */
	#mayDeclareCounters() {
		const styles = this.#flowContext.styles;
		if (!styles) return true;
		if (styles !== this.#counterStyles) {
			this.#counterStyles = styles;
			this.#countersDeclared = this.#inlineCounters || declaresCounters(styles);
		}
		return this.#countersDeclared;
	}

	/**
	 * Install the composite sheet if measurement changed it since the last
	 * composition. Called only at composition points: the composite is
	 * `@scope (fragment-container)`, so measurement never depends on it,
	 * while every mutation of a document sheet forces a full layout.
	 */
	#registerContainer(el) {
		this.#composedContainers.push(new WeakRef(el));
	}

	#applyLiveProperty(name, value) {
		for (let i = this.#composedContainers.length - 1; i >= 0; i--) {
			const el = this.#composedContainers[i].deref();
			if (!el) {
				this.#composedContainers.splice(i, 1);
				continue;
			}
			if (value === null) el.style.removeProperty(name);
			else el.style.setProperty(name, value);
		}
	}

	#ensureStyleSheet() {
		if (!this.#compositeDirty || !this.#contentStyles) return;
		this.#compositeDirty = false;
		// An owned sheet keeps the UA layer in a static sheet of its own.
		const withUaLayer = !!this.#styleSheet && !this.#ownsStyleSheet;
		const text = buildCompositeText(
			[...this.#flowContext.styleSheets],
			this.#flowContext.handlers.getInjectedSheet(),
			{ isPageBased: this.#isPageBased, withUaLayer, withFirstLetter: this.#firstLetterStyled },
		);
		// A segment that added no normalization rules leaves the text as it
		// was; reinstalling it would only cost the layout.
		if (text === this.#compositeText && this.#compositeRuleIndex != null) return;
		this.#compositeText = text;
		if (!this.#styleSheet) {
			this.#styleSheet = new CSSStyleSheet();
			this.#ownsStyleSheet = true;
			if (this.#isPageBased) {
				this.#uaLayerSheet = new CSSStyleSheet();
				this.#uaLayerSheet.replaceSync(buildUaLayerText());
				document.adoptedStyleSheets.push(this.#uaLayerSheet);
			}
			document.adoptedStyleSheets.push(this.#styleSheet);
		}
		// Replace the previously-installed composite rule so a reinstall never
		// duplicates rules.
		if (
			this.#compositeRuleIndex != null &&
			this.#compositeRuleIndex < this.#styleSheet.cssRules.length
		) {
			this.#styleSheet.deleteRule(this.#compositeRuleIndex);
		}
		this.#compositeRuleIndex = this.#styleSheet.cssRules.length;
		this.#styleSheet.insertRule(text, this.#compositeRuleIndex);
	}

	#teardownStyleSheet() {
		this.#compositeRuleIndex = null;
		this.#compositeText = null;
		this.#compositeDirty = false;
		if (!this.#styleSheet || !this.#ownsStyleSheet) return;
		document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
			(s) => s !== this.#styleSheet && s !== this.#uaLayerSheet,
		);
		this.#styleSheet = null;
		this.#uaLayerSheet = null;
		this.#ownsStyleSheet = false;
	}
}
