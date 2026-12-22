import { DOMLayoutNode } from "../layout/layout-node.js";
import { runLayoutGenerator, getLayoutAlgorithm } from "../layout/layout-driver.js";
import { FragmentationContext } from "./fragmentation-context.js";
import {
	PageResolver,
	resolveForcedBreakValue,
	resolveNextPageBreakBefore,
	requiredPageSide,
	isSideSpecificBreak,
} from "../resolvers/page-resolver.js";
import { RegionResolver } from "../resolvers/region-resolver.js";
import { CounterState, declaresCounters, parseCounterDirective, walkFragmentTree } from "./counter-state.js";
import { ConstraintSpace, FRAGMENTATION_COLUMN } from "./constraint-space.js";
import { Fragment } from "./fragment.js";
import "../components/content-measure.js";
import "../components/fragment-container.js";
import { Measurer } from "../measurement/measure.js";
import { NullMeasurer } from "../measurement/null-measurer.js";
import { setTargetDevicePixelRatio } from "../measurement/line-box.js";
import { FlowContext } from "./flow-context.js";
import { locate } from "./locate.js";
import { isAvoidBreakValue } from "./tokens.js";
import { defaultHandlers } from "../handlers/catalog.js";
import { UA_DEFAULTS } from "../styles/ua-defaults.js";
import { buildCompositeText, buildUaLayerText } from "../styles/composite-sheet.js";

// Content that can declare counters without a processed rule.
const INLINE_COUNTERS = "[style*=counter i], style, link";

/** @import { LayoutHandler } from "../handlers/handler.js" */
/** @import { HandlerRegistry } from "../handlers/registry.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */
/** @import { FlowAxes } from "../layout/flow-axes.js" */

const MAX_ZERO_PROGRESS = 5;

function breakTokensEqual(left, right) {
	if (left === null || right === null) return left === right;
	return left.equals(right);
}

function counterSnapshotsEqual(left, right) {
	if (left === null || right === null) return left === right;
	if (left.frames.size !== right.frames.size) return false;
	for (const [name, frames] of left.frames) {
		const other = right.frames.get(name);
		if (!other || other.length !== frames.length) return false;
		for (let i = 0; i < frames.length; i++) {
			if (frames[i].value !== other[i].value || frames[i].scope !== other[i].scope) return false;
		}
	}
	return true;
}

// Whether re-laying a fragmentainer left the state the next one resumes from
// as it was: the resume point and queue of the main flow and of every parallel
// flow, the counters and page number, and the count of pushed forced breaks.
// A fragment that matches can be swapped in without re-laying the rest of the
// flow.
function fragmentOutputsEqual(left, right) {
	if (!breakTokensEqual(left.breakToken, right.breakToken)) return false;
	if (left.pushedBreakMark !== right.pushedBreakMark) return false;
	if (left.page !== right.page) return false;
	if (!counterSnapshotsEqual(left.counterState, right.counterState)) return false;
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

// Per root fragment: the parallel-flow fragments its compose callbacks build,
// and how many compose callbacks handlers added from their edge hooks.
const composeInputs = new WeakMap();

// Equal on every field Fragment#build and FragmentationContext read.
// Constraints are left out: they are resolved from the fragmentainer index and
// the incoming break token, which the callers have already matched.
function fragmentTreesEqual(left, right) {
	if (
		left.node !== right.node ||
		left.blockSize !== right.blockSize ||
		left.inlineSize !== right.inlineSize ||
		left.blockOffset !== right.blockOffset ||
		left.isBlank !== right.isBlank ||
		left.isFirst !== right.isFirst ||
		left.isLast !== right.isLast ||
		left.isRepeated !== right.isRepeated ||
		left.truncateMarginBlockStart !== right.truncateMarginBlockStart ||
		left.truncateMarginBlockEnd !== right.truncateMarginBlockEnd ||
		left.needsBlockClip !== right.needsBlockClip ||
		left.hasFixedBlockSize !== right.hasFixedBlockSize ||
		left.bodyMarginOffset !== right.bodyMarginOffset ||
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
	if (left.childFragments.length !== right.childFragments.length) return false;
	return left.childFragments.every((child, i) => fragmentTreesEqual(child, right.childFragments[i]));
}

// Whether two layouts of one fragmentainer, both passing fragmentOutputsEqual,
// compose the same element. A handler's edge compose callback reads layout
// the engine cannot see, so a fragment carrying one never compares equal.
function fragmentsComposeEqual(left, right) {
	const leftInputs = composeInputs.get(left) ?? { edges: 0, flows: [] };
	const rightInputs = composeInputs.get(right) ?? { edges: 0, flows: [] };
	if (leftInputs.edges > 0 || rightInputs.edges > 0) return false;
	if (leftInputs.flows.length !== rightInputs.flows.length) return false;
	for (let i = 0; i < leftInputs.flows.length; i++) {
		const leftFlow = leftInputs.flows[i];
		const rightFlow = rightInputs.flows[i];
		if (leftFlow === null || rightFlow === null) {
			if (leftFlow !== rightFlow) return false;
			continue;
		}
		if (!breakTokensEqual(leftFlow.breakToken, rightFlow.breakToken)) return false;
		if (!fragmentTreesEqual(leftFlow.fragment, rightFlow.fragment)) return false;
	}
	return fragmentTreesEqual(left, right);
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

function hasPlacedContent(fragment) {
	return fragment.blockSize > 0 || fragment.childFragments.some(hasPlacedContent);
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

function loadImageProbe(img, signal) {
	return new Promise((resolve) => {
		const probe = new Image();
		const cleanup = () => {
			probe.onload = null;
			probe.onerror = null;
			signal?.removeEventListener("abort", onAbort);
		};
		const onAbort = () => {
			probe.src = "";
			cleanup();
			resolve();
		};
		if (signal?.aborted) {
			onAbort();
			return;
		}
		signal?.addEventListener("abort", onAbort, { once: true });
		probe.onload = () => {
			img.width = probe.naturalWidth;
			img.height = probe.naturalHeight;
			cleanup();
			resolve();
		};
		probe.onerror = () => {
			img.remove();
			cleanup();
			resolve();
		};
		probe.src = img.src;
	});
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
	/**
	 * Global handler registry, in execution order. Each flow copies this list
	 * at construction, so a change applies to flows constructed afterwards.
	 * Every entry runs: a subclass pushed beside its parent runs as a second
	 * handler, so replace the parent's entry when only the subclass should.
	 *
	 * @type {Array<typeof LayoutHandler>}
	 */
	static handlers = [...defaultHandlers];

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
	// Whether handlers have prepared the source and owe it a restoreContent().
	#prepared = false;
	// Whether afterLayout() has fired for the current layout.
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
	// How many of those were yielded before the layout settled.
	#provisional = 0;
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
	 */
	constructor(content, options = {}) {
		super();
		this.#options = options;
		this.#flowContext = new FlowContext({ handlerClasses: Fragmenter.handlers, flow: this });

		this.#startIndex = options.continuation?.fragmentainerIndex ?? 0;
		this.#startOffset = options.continuation?.blockOffset ?? 0;
		this.#fragmentainerIndex = this.#startIndex;
		this.#pageCounter = this.#startIndex;

		if (options.styleSheet) {
			this.#styleSheet = options.styleSheet;
		}

		// Normalize Element → DocumentFragment (clone into fragment)
		if (content.nodeType === 1 /* ELEMENT_NODE */) {
			const frag = document.createDocumentFragment();
			frag.appendChild(content.cloneNode(true));
			this.#content = frag;
		} else {
			this.#content = content;
		}

		// Add lazy loading to images with explicit dimensions so the browser
		// doesn't fetch them eagerly before they're needed for layout.
		// Mock nodes (unit tests) may not implement querySelectorAll.
		if (typeof this.#content.querySelectorAll === "function") {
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
		if (!(this.#measurer instanceof Measurer)) return 0;
		return this.#measurer.segmentFor(this.#breakToken);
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
		// Lazy initialization
		if (!this.#done && (!this.#tree || !this.#measureElement)) this.#layout();

		if (!this.#done) {
			this.#step();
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
			});
			el = this.#context.next().value;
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
	 * reads, or when a handler composes it with a callback from
	 * `beforeContentLayout()` or `afterContentLayout()`, whose output the
	 * engine cannot compare. Null while iteration is still laying out, when
	 * settling changed no layout, and when only fragmentainers composed after
	 * settling were affected.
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
			layoutFragments: [...this.#fragments],
			layoutIndexOffset: this.#startIndex,
			previous: prev,
			handlers: this.#flowContext.handlers,
			indexOffset: this.#startIndex + position,
		});
	}

	#runToEnd() {
		while (!this.#done) this.#step();
		this.#setTotalPages();
	}

	// `#restartLayout` truncates `#fragments` in place, so a hook holding the
	// live array would watch it shrink mid-pass.
	#passContext(pass, fromIndex) {
		const fragments = [...this.#fragments];
		return {
			pass,
			fromIndex,
			fragments,
			locate: (element) => locate(fragments, element, { indexOffset: this.#startIndex }),
		};
	}

	/**
	 * Fire afterLayout() once for the settled layout. Callers run it only at
	 * the public entry points, after settlement, so speculative stepping and
	 * revalidation never announce a layout that may still change.
	 */
	#announceCompletion() {
		if (this.#completed || !this.#done) return;
		this.#completed = true;
		const fragments = [...this.#fragments];
		const indexOffset = this.#startIndex;
		this.#flowContext.handlers.afterLayout({
			fragments,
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
				this.#flowContext.handlers.beforeLayoutPass({ pass, fromIndex });
				this.#restartLayout(fromIndex, { rebuild: true });
				this.#runToEnd();
				continue;
			}

			const indices = new Set();
			for (const element of invalidations) {
				for (const location of context.locate(element)) indices.add(location.index);
			}
			if (indices.size === 0) return;
			const ordered = [...indices].sort((left, right) => left - right);
			fromIndex = ordered[0];
			this.#flowContext.handlers.beforeLayoutPass({ pass, fromIndex });
			this.#revalidateFragments(ordered);
		}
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

			if (!fragmentOutputsEqual(candidate, oldFragment)) {
				this.#changedFrom = Math.min(this.#changedFrom ?? Infinity, absoluteIndex);
				this.#runToEnd();
				return;
			}
			if (!fragmentsComposeEqual(candidate, oldFragment)) {
				this.#changedFrom = Math.min(this.#changedFrom ?? Infinity, absoluteIndex);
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
			const entries = this.#flowContext.handlers.getFlows();
			for (let i = 0; i < entries.length; i++) entries[i].flow.restore(snapshots[i]);
		}

		this.#mainDone = this.#fragments.some(
			(fragment) => !fragment.isBlank && fragment.breakToken === null,
		);
		const pendingFlow = this.#flowContext.handlers
			.getFlows()
			.some(({ flow }) => flow.hasPending);
		this.#done = this.#mainDone && !pendingFlow;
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
		// Source styles may have been edited since the last layout, inline
		// counter declarations included.
		this.#flowContext.styleEpoch++;
		this.#flowContext.layoutEpoch++;
		this.#inlineCounters = true;
		this.#counterStyles = null;
		if (rebuild) {
			if (this.#initialFlowSnapshots) {
				const entries = this.#flowContext.handlers.getFlows();
				for (let i = 0; i < entries.length; i++) {
					entries[i].flow.restore(this.#initialFlowSnapshots[i]);
				}
			}
			// Release, reassemble and restore; #layout then replaces the
			// handlers with fresh instances that prepare the source again.
			this.releaseMeasurer();
			this.#restoreSource();
			this.#tree = null;
			this.#initialFlowSnapshots = null;
			this.#layout(true);
		} else if (retree || !this.#tree || !this.#measureElement) {
			// Setting up or reattaching the measurer builds the style cache.
			this.#layout(retree);
		} else if (this.#measurer instanceof Measurer) {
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

		const pushedBreakMark = prev?.pushedBreakMark ?? 0;
		for (let i = this.#pushedBreaks.length - 1; i >= pushedBreakMark; i--) {
			const { node, breakBefore } = this.#pushedBreaks[i];
			node.breakBefore = breakBefore;
		}
		this.#pushedBreaks.length = pushedBreakMark;
		this.#fragments.length = position;

		this.#resumeFrom(prev);
		if (this.#measurer.arrange(this.#breakToken, this.#tree)) this.#compositeDirty = true;
		this.#context = null;
		return { position, previous: prev };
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
				.map(({ flow }) => flow.snapshot());
		}
		const fragment = this.#nextFragment();
		// Store the settled output state used to resume the following fragment.
		fragment.flowSnapshots = this.#flowContext.handlers
			.getFlows()
			.map(({ flow }) => flow.snapshot());
		fragment.pushedBreakMark = this.#pushedBreaks.length;

		if (this.#startIndex === 0 && this.#fragments.length === 1) {
			fragment.isFirst = true;
		}

		// Blank pages skip layout, so their break token says nothing
		// about main-flow progress.
		if (fragment.breakToken === null && !fragment.isBlank) {
			this.#mainDone = true;
		}

		// Zero-progress guard. Overflow continuing past a box's block-end
		// (CSS Fragmentation §2.1) is progress that adds no extent to the box. A
		// forced break is progress too: layout resumes past it.
		if (
			fragment.breakToken &&
			!fragment.isBlank &&
			!hasPlacedContent(fragment) &&
			!resolveForcedBreakValue(fragment.breakToken)
		) {
			this.#zeroProgressCount++;
			if (this.#zeroProgressCount >= MAX_ZERO_PROGRESS) {
				console.warn(
					`Fragmenter: stopped after ${MAX_ZERO_PROGRESS} consecutive zero-progress fragmentainers`,
				);
				this.#done = true;
				fragment.isLast = true;
				this.#setTotalPages();
				return fragment;
			}
		} else {
			this.#zeroProgressCount = 0;
		}

		const pendingFlow = this.#flowContext.handlers.getFlows().some(({ flow }) => flow.hasPending);
		if (fragment.breakToken === null && !pendingFlow && !fragment.isBlank) {
			this.#done = true;
			fragment.isLast = true;
		}
		this.#setTotalPages();

		return fragment;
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
	 * Lay out one fragmentainer with two-pass earlyBreak support
	 * and iterative post-layout adjustment.
	 *
	 * After content layout, this.#flowContext.handlers.afterContentLayout() is called.
	 * If any handler requests a different block-end reservation than
	 * what was used, layout is re-run with the updated constraint
	 * space. This repeats until the reservation stabilises or the
	 * iteration limit is reached.
	 */
	#layoutFragmentainer(rootNode, constraintSpace, breakToken) {
		const RootAlgoClass = getLayoutAlgorithm(rootNode);

		const layoutChildFn = (child, cs) => {
			const ChildAlgoClass = getLayoutAlgorithm(child);
			return runLayoutGenerator(new ChildAlgoClass(child, cs, null));
		};
		const { reservedBlockStart, reservedBlockEnd, callbacks: initialCallbacks } = this.#mainDone
			? { reservedBlockStart: 0, reservedBlockEnd: 0, callbacks: [] }
			: this.#flowContext.handlers.beforeContentLayout({
				rootNode,
				constraintSpace,
				breakToken,
				layoutChild: layoutChildFn,
			});

		let iterationLimit = 3;
		const flowEntries = this.#flowContext.handlers.getFlows();
		const flowSnapshots = flowEntries.map(({ flow }) => flow.snapshot());
		const flowReservations = flowEntries.map(() => 0);
		const reservationHistory = flowEntries.map(() => new Set());
		const flowLimits = flowEntries.map(() => Infinity);
		const conservativeReservations = flowEntries.map(() => false);
		const flowFragments = flowEntries.map(() => null);
		const flowInputTokens = flowEntries.map(() => null);
		let postLayoutReserved = 0;
		let postLayoutCallbacks = [];
		let result;
		let mainLimit = Infinity;
		const pushFlowAnchor = (handler, anchor) => {
			const limit = handler.getFlowBreak({ fragment: result.fragment, anchor, breakToken });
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
				for (let i = 0; i < flowEntries.length; i++) {
					flowEntries[i].flow.restore(flowSnapshots[i]);
					flowFragments[i] = null;
					flowInputTokens[i] = null;
				}
			}
			const flowTotal = flowReservations.reduce((s, n) => s + n, 0);
			const totalReservedEnd = reservedBlockEnd + postLayoutReserved + flowTotal;
			let adjustedSpace = constraintSpace;
			if (reservedBlockStart > 0 || totalReservedEnd > 0 || mainLimit < Infinity) {
				adjustedSpace = new ConstraintSpace({
					availableInlineSize: constraintSpace.availableInlineSize,
					availableBlockSize:
						Math.min(mainLimit, constraintSpace.availableBlockSize - reservedBlockStart - totalReservedEnd),
					fragmentainerBlockSize: constraintSpace.fragmentainerBlockSize - totalReservedEnd,
					blockOffsetInFragmentainer:
						constraintSpace.blockOffsetInFragmentainer + reservedBlockStart,
					fragmentationType: constraintSpace.fragmentationType,
				});
			}

			if (this.#mainDone) {
				const emptyFragment = new Fragment(rootNode, 0);
				emptyFragment.inlineSize = adjustedSpace.availableInlineSize;
				result = { fragment: emptyFragment, breakToken: null };
			} else {
				result = runLayoutGenerator(new RootAlgoClass(rootNode, adjustedSpace, breakToken));
				if (result.earlyBreak) {
					result = runLayoutGenerator(
						new RootAlgoClass(rootNode, adjustedSpace, breakToken, result.earlyBreak),
					);
				}
				if (this.#measurer.extendPastLookahead(result.fragment, breakToken, rootNode)) {
					this.#compositeDirty = true;
					return this.#layoutFragmentainer(rootNode, constraintSpace, breakToken);
				}
			}

			const adjustment = this.#flowContext.handlers.afterContentLayout({
				fragment: result.fragment,
				constraintSpace,
				breakToken,
			});
			const legacyReserved = adjustment.reservedBlockEnd;
			const legacyCallbacks = adjustment.callbacks;

			let flowsSettled = true;
			let pushedForward = false;
			for (let i = 0; i < flowEntries.length; i++) {
				const { handler, flow } = flowEntries[i];
				let cap = Math.min(
					handler.getFlowCap({ constraintSpace, continuationOnly: this.#mainDone }),
					flowLimits[i],
				);
				if (iter === iterationLimit) {
					cap = Math.min(cap, Math.max(0, constraintSpace.availableBlockSize -
						reservedBlockStart - reservedBlockEnd - legacyReserved - result.fragment.blockSize -
						(flowTotal - flowReservations[i])));
				}
				const save = flow.snapshot();
				// On drainage pages (main done, flow has carry-over) we don't
				// re-extract bodies — the flow queue already holds the in-progress
				// item, and re-extracting would re-enqueue completed bodies from
				// earlier pages.
				if (!this.#mainDone) {
					const { children, pushForward } = handler.extractFlowChildren({
						fragment: result.fragment,
						breakToken,
						cap,
					});
					for (const el of pushForward) {
						if (pushFlowAnchor(handler, el)) {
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
				let flowResult = flow.layoutFragmentainer(handler.getFlowLayoutSpace({ constraintSpace, cap }));

				const retryAtAnchor = (candidate) => {
					const rejected = candidate.rejectedNode ?? candidate.breakToken?.childBreakTokens
						.find((token) => isAvoidBreakValue(token.node.breakInside))?.node;
					if (!rejected || !pushFlowAnchor(handler, handler.getFlowAnchor({ node: rejected }))) return false;
					flow.restore(save);
					pushedForward = true;
					flowsSettled = false;
					iterationLimit++;
					return true;
				};
				if (retryAtAnchor(flowResult)) continue;

				let needed = handler.getFlowReservation({ fragment: flowResult.fragment });
				let fitsRemainingSpace = false;
				const actualRemaining = Math.max(0, constraintSpace.availableBlockSize -
					reservedBlockStart - reservedBlockEnd - legacyReserved - result.fragment.blockSize -
					(flowTotal - flowReservations[i]));
				if (needed > actualRemaining && (needed <= flowReservations[i] || iter === iterationLimit)) {
					// Main-flow minimum progress can exceed its reservation-adjusted cap.
					// Commit only the parallel content that fits beside the actual result.
					flow.restore(queued);
					flowResult = flow.layoutFragmentainer(
						handler.getFlowLayoutSpace({ constraintSpace, cap: Math.min(cap, actualRemaining) }),
					);
					if (retryAtAnchor(flowResult)) continue;
					needed = handler.getFlowReservation({ fragment: flowResult.fragment });
					if (needed > actualRemaining && result.fragment.blockSize > 0) {
						flow.restore(queued);
						flowResult = flow.layoutFragmentainer(handler.getFlowLayoutSpace({ constraintSpace, cap: 0 }));
						needed = 0;
					}
					fitsRemainingSpace = needed <= actualRemaining;
				}
				if (needed > flowReservations[i] && reservationHistory[i].has(needed)) {
					const completePrefix = flowResult.fragment.childFragments
						.filter((child) => !child.breakToken)
						.map((child) => child.blockOffset + child.blockSize + needed - flowResult.fragment.blockSize)
						.findLast((end) => end > flowReservations[i] && end < Math.min(cap, needed));
					if (completePrefix !== undefined) {
						// Reservation cycle: try the last complete child boundary before
						// splitting a child into the space the current main flow leaves.
						flowLimits[i] = completePrefix;
						flowReservations[i] = completePrefix;
						reservationHistory[i].add(completePrefix);
						iterationLimit += 2;
						flow.restore(save);
						flowsSettled = false;
						continue;
					}
					// Reservation cycle: keep the current main fragment and split the
					// parallel flow into the space it actually leaves on this page.
					const remaining = Math.max(0, constraintSpace.availableBlockSize -
						reservedBlockStart - reservedBlockEnd - legacyReserved - result.fragment.blockSize -
						(flowTotal - flowReservations[i]));
					const full = flow.snapshot();
					flow.restore(queued);
					const bounded = flow.layoutFragmentainer(
						handler.getFlowLayoutSpace({ constraintSpace, cap: Math.min(cap, remaining) }),
					);
					if (retryAtAnchor(bounded)) continue;
					const boundedReservation = handler.getFlowReservation({ fragment: bounded.fragment });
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

			const settled = flowsSettled && !pushedForward && legacyReserved === postLayoutReserved;
			postLayoutReserved = legacyReserved;
			postLayoutCallbacks = legacyCallbacks;
			if (settled) break;
		}

		const flowCallbacks = [];
		for (let i = 0; i < flowEntries.length; i++) {
			const fragment = flowFragments[i];
			if (!fragment) continue;
			const { handler } = flowEntries[i];
			const flowBreakToken = flowInputTokens[i];
			flowCallbacks.push(({ element }) =>
				handler.composeFlowFragment({ element, fragment, breakToken: flowBreakToken }),
			);
		}

		const allCallbacks = [...initialCallbacks, ...postLayoutCallbacks, ...flowCallbacks];
		if (allCallbacks.length > 0) {
			result.fragment.composeCallbacks = allCallbacks;
		}
		composeInputs.set(result.fragment, {
			edges: initialCallbacks.length + postLayoutCallbacks.length,
			flows: flowFragments.map((fragment, i) =>
				fragment ? { fragment, breakToken: flowInputTokens[i] } : null,
			),
		});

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

		for (const { handler } of this.#flowContext.handlers.getFlows()) {
			handler.prepareFragmentainer({ constraintSpace, constraints });
		}

		// Sync DOM measurement container
		this.#measurer.applyConstraintSpace(constraintSpace);

		// Layout this fragmentainer (with two-pass earlyBreak support)
		const result = this.#layoutFragmentainer(this.#tree, constraintSpace, this.#breakToken);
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
		if (!this.#counterState.isEmpty() || this.#mayDeclareCounters()) {
			walkFragmentTree(result.fragment, prevBT, this.#counterState, this.#measurer?.contentRoot ?? null,
				result.fragment.constraints.pageBoxSize ? ({ reset, set, increment }) => {
					for (const entry of reset) this.#pageCounter = entry.value;
					for (const entry of set) this.#pageCounter = entry.value;
					for (const entry of increment) this.#pageCounter += entry.value;
				} : null);
		}
		if (result.fragment.constraints.pageBoxSize) result.fragment.page = this.#pageCounter;
		if (!this.#counterState.isEmpty()) {
			result.fragment.counterState = this.#counterState.snapshot();
		}

		// Advance state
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

	#rootNode(element) {
		const node = new DOMLayoutNode(element);
		node.context = this.#flowContext;
		return node;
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
	 * `width`/`height` options.
	 */
	#adoptFlowAxes() {
		const { axes } = this.#flowContext;
		if (this.#resolver instanceof PageResolver || this.#resolver instanceof RegionResolver) {
			this.#resolver.axes = axes;
		}
		if (this.#fixedSize) this.#constraintSpace = fixedConstraintSpace(this.#options, axes);
	}

	/**
	 * Internal sync initialization.
	 */
	#layout(forceUpdate = false) {
		if (this.#tree && this.#measureElement && !forceUpdate) return;
		const content = this.#content;
		const styles = this.#styles;

		if (this.#measurer instanceof NullMeasurer) {
			// A pre-built tree has no source DOM to re-derive itself from, so
			// there is nothing to rebuild — just restore the stepper's state.
			this.#tree = content;
			this.#measureElement = { applyConstraintSpace: () => {} };
			return;
		}
		if (this.#tree && !this.#measureElement && this.#measurer) {
			// Measurer was released — reattach it without rebuilding the tree.
			// The tree's DOMLayoutNode wrappers still reference the same
			// element objects; moving them back into the measurer restores
			// live measurement capability.
			const contentRoot = this.#measurer.reattach(this.#seedConstraintSpace());
			this.#measureElement = { applyConstraintSpace: () => {} };
			this.#contentStyles = this.#measurer.getContentStyles();
			if (forceUpdate) {
				this.#measurer.indexSource();
				this.#tree = this.#rootNode(contentRoot);
			}
			const initialChildren = this.#measurer.initialChildren;
			if (initialChildren) {
				this.#tree.setChildren(initialChildren);
			}
			return;
		}

		if (this.#measureElement) {
			// Rebuild the layout tree over the attached measurer, whose current
			// arrangement it starts from. #measureElement is only a stub.
			this.#measurer.indexSource();
			this.#measurer.refreshStyleCache();
			this.#tree = this.#rootNode(this.#measurer.contentRoot);
			const initialChildren = this.#measurer.initialChildren;
			if (initialChildren) {
				this.#tree.setChildren(initialChildren);
			}
		} else if (typeof DocumentFragment !== "undefined" && content instanceof DocumentFragment) {
			// Delegate to the Measurer class, which handles segmented
			// measurement when top-level children have forced breaks.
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
			// Read before setup moves the content into the measurer.
			this.#inlineCounters = content.querySelector(INLINE_COUNTERS) !== null;
			this.#counterStyles = null;
			this.#measurer = new Measurer(content, layoutStyles, this.#flowContext, {
				inheritWritingMode: !this.#isPageBased,
			});
			this.#prepared = true;
			const contentRoot = this.#measurer.setup(() => {
				this.#adoptFlowAxes();
				return this.#seedConstraintSpace();
			});

			this.#tree = this.#rootNode(contentRoot);
			this.#measureElement = { applyConstraintSpace: () => {} };
			this.#contentStyles = this.#measurer.getContentStyles();
			this.#compositeDirty = true;

			// If segmented, override root's children with the first segment
			const initialChildren = this.#measurer.initialChildren;
			if (initialChildren) {
				this.#tree.setChildren(initialChildren);
			}
		} else {
			// A pre-built layout tree (createFragments, unit tests). Nothing to
			// measure, so the flow drives a NullMeasurer and composes nothing.
			this.#tree = content;
			this.#tree.context = this.#flowContext;
			// No principal writing mode is read, so the resolver keeps the axes
			// its caller gave it.
			if (this.#fixedSize) {
				this.#constraintSpace = fixedConstraintSpace(this.#options, this.#flowContext.axes);
			}
			this.#measurer = new NullMeasurer(content);
			this.#measureElement = { applyConstraintSpace: () => {} };
		}

		this.#counterState = new CounterState();
	}

	/**
	 * Preload fonts and images before layout.
	 *
	 * Optional — call before iterating if you need fonts and images
	 * to be fully loaded for accurate measurement.
	 *
	 * @param {{ signal?: AbortSignal, timeout?: number }} [options] - The timeout defaults to 10,000 ms. Pass `0` to disable it.
	 * @returns {Promise<void>}
	 */
	async preload(options = {}) {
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
		const styles = this.#styles;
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
					this.#fontDisplayEdits.push({
						style: rule.style,
						fontDisplay: rule.style.getPropertyValue("font-display"),
					});
					rule.style.setProperty("font-display", "block");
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

	/**
	 * For images missing a `width` or `height` attribute, a load error removes
	 * the image from the flow, while a timeout or abort leaves it in place.
	 *
	 * @param {{ signal?: AbortSignal, timeout?: number }} [options] - See `preload()`.
	 * @returns {Promise<void[]>}
	 */
	preloadImages(options = {}) {
		const images = this.#content.querySelectorAll("img:not([width][height])");
		const signal = preloadSignal(options);
		const promises = [];
		for (const img of images) {
			if (img.complete && img.naturalWidth > 0) continue;
			promises.push(loadImageProbe(img, signal));
		}
		return Promise.all(promises);
	}

	/**
	 * Release the measurement container, moving content back to a
	 * detached DocumentFragment. The measurer is removed from the DOM
	 * but the source elements remain accessible (for MutationSync).
	 *
	 * If `reflow()` is called later, `layout()` recreates the measurer
	 * from the saved fragment.
	 */
	releaseMeasurer() {
		if (!this.#measurer) return;
		const attached = this.#measurer.isActive && !(this.#measurer instanceof NullMeasurer);
		if (attached) this.#flowContext.handlers.releaseMeasurement();
		const result = this.#measurer.release();
		this.#content = result.content;
		this.#measureElement = null;
	}

	// Undo handler preparation on the reassembled source. Runs once per
	// preparation, before handlers are replaced or destroyed.
	#restoreSource() {
		if (!this.#prepared) return;
		this.#prepared = false;
		this.#flowContext.handlers.restoreContent({ content: this.#content });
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
		this.releaseMeasurer();
		this.#restoreSource();
		this.#measurer = null;
		this.#flowContext.handlers.destroy();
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
	#ensureStyleSheet() {
		if (!this.#compositeDirty) return;
		this.#compositeDirty = false;
		// An owned sheet keeps the UA layer in a static sheet of its own.
		const withUaLayer = !!this.#styleSheet && !this.#ownsStyleSheet;
		const text = buildCompositeText(
			this.#flowContext.handlers.getAdoptedSheets(),
			this.#flowContext.handlers.getInjectedSheet(),
			{ isPageBased: this.#isPageBased, withUaLayer },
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
