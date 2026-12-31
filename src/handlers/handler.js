import { SourceStamps } from "../fragmentation/source-stamps.js";

/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { FlowContext } from "../fragmentation/flow-context.js" */
/** @import { ParallelFlow } from "../fragmentation/parallel-flow.js" */
/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { FragmentResult, FragmentResultOptions } from "../fragmentation/fragment-result.js" */
/** @import { Fragmentainer } from "../fragmentation/fragmentainer.js" */
/** @import { BreakToken } from "../fragmentation/tokens.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */
/** @import { LayoutRequest } from "../layout/layout-request.js" */
/** @import { PageConstraints } from "../resolvers/page-resolver.js" */
/** @import { RegionConstraints } from "../resolvers/region-resolver.js" */

/**
 * @typedef {object} FragmentLocation
 * @property {number} index - Absolute fragmentainer index.
 * @property {Fragment} fragment
 * @property {boolean} isContinuation - Whether the element began on an earlier fragmentainer.
 */

/**
 * @callback LocateFunction
 * @param {Element} element - A source element.
 * @returns {FragmentLocation[]} Every fragmentainer the element occupies, in order.
 */

/**
 * A container's border plus padding on each logical side, in CSS pixels, as
 * its computed style gives them. They describe the whole box, so on a
 * continuation the block-start inset may already have been used.
 *
 * @typedef {object} LayoutEdges
 * @property {number} inlineStart
 * @property {number} inlineEnd
 * @property {number} blockStart
 * @property {number} blockEnd
 * @property {number} inline - Sum of inlineStart and inlineEnd.
 * @property {number} block - Sum of blockStart and blockEnd.
 */

/**
 * How a handler lays out a box: a `FragmentResult` or its options for a box it
 * lays out itself, else what `layout()` or a measurement gave it.
 *
 * | `fragment` | `breakToken` | Meaning                                              |
 * | ---------- | ------------ | ---------------------------------------------------- |
 * | set        | null         | The rest of the box is here.                         |
 * | set        | set          | Part is here, and the rest on the next fragmentainer. |
 * | null       | set          | Moved to the next fragmentainer. What follows carries on. |
 * | null       | null         | Removed from the flow: `REMOVED`.                    |
 *
 * @typedef {FragmentResult|FragmentResultOptions|NodeLayoutFragment} NodeLayoutResult
 *
 * @typedef {object} NodeLayoutFragment
 * @property {Fragment|null} fragment
 * @property {BreakToken|null} [breakToken] - Defaults to the fragment's token. Pass null to end the box here.
 */

/**
 * Lay out the box with the handlers after this one and then the engine, and
 * everything inside it. It can be called once, and what yielding it returns is
 * the handler's to change and return. When the container turns out to break
 * before the box, the hook ends at the `yield`.
 *
 * @callback LayoutFunction
 * @param {{ constraintSpace?: ConstraintSpace }} [options] - Defaults to the space the handler received.
 * @returns {LayoutRequest} Yield it on its own to receive `{ fragment, breakToken }`.
 *   `fragment` is null when a later handler moved or removed the box.
 */

/**
 * Return this from `layoutNode()` to take a box out of the flow.
 *
 * @type {Readonly<{ fragment: null, breakToken: null }>}
 */
export const REMOVED = Object.freeze({ fragment: null, breakToken: null });

/**
 * @typedef {object} FragmentLayoutResult
 * @property {{ blockStart?: number|null, blockEnd?: number|null }|null} [reserved] - CSS pixels kept clear of main-flow content at each block edge.
 * @property {unknown} [data] - Handler data for this fragmentainer, passed to `afterLayout()` and `renderFragment()`.
 * @property {unknown} [breakData] - Handler data for the next fragmentainer's `beforeLayout()`.
 * @property {boolean} [hasPending] - Whether this handler still has deferred content needing another fragmentainer.
 * @property {Element[]} [placed] - Source elements this handler renders in this fragmentainer, for `locate()` to find.
 */

/**
 * @typedef {object} LayoutPassInput
 * @property {number} pass - Zero-based pass that just finished.
 * @property {number} fromIndex - Absolute index the pass restarted from.
 * @property {number} indexOffset - Absolute index of `fragments[0]`.
 * @property {readonly Fragment[]} fragments - The settled fragments.
 * @property {LocateFunction} locate - Lookup over `fragments`.
 */

/**
 * Base lifecycle contract for layout handlers. Hooks receive one object of
 * named values; every hook is optional. Stages run in the order listed:
 * setup, measure, fragment layout, settlement, composition, and cleanup.
 *
 * The registry constructs each handler with the owning flow's context and
 * calls `init()` once construction is complete, so field initializers can
 * read `this.context`.
 *
 * `beforeLayout()`, `layoutNode()` and `afterLayout()` can be generators. One
 * measures a box by yielding `node.layoutNextFragment()`, and several by
 * yielding an array of them. One that yields nothing can be a plain method.
 */
export class LayoutHandler {
	/** Unique key for matching this class to its data after transfer. */
	static transferId = null;

	/** @type {SourceStamps|null} */
	#stamps = null;

	/**
	 * @param {FlowContext|null} [context] - Owning flow context. Handlers that
	 *   create layout nodes or parallel flows hand it on to them.
	 */
	constructor(context = null) {
		/** @type {FlowContext|null} */
		this.context = context;
	}

	/**
	 * Per-handler reversible source DOM mutation log, allocated lazily.
	 * Unwound automatically in LIFO order after `restoreContent()`.
	 *
	 * @returns {SourceStamps}
	 */
	get stamps() {
		if (!this.#stamps) {
			this.#stamps = new SourceStamps();
		}
		return this.#stamps;
	}

	/**
	 * Whether this handler has touched `this.stamps`.
	 *
	 * @returns {boolean}
	 */
	get hasStamps() {
		return this.#stamps !== null;
	}

	/**
	 * Read flow options. Called on the fresh instance after construction.
	 *
	 * @param {object} input
	 * @param {object} input.options - Fragmenter options. `isPageBased` is true
	 *   for a supplied or automatically created `PageResolver`.
	 * @returns {void}
	 */
	init() {}

	/**
	 * Inspect one leaf style rule of the flow's stylesheets.
	 *
	 * @param {object} input
	 * @param {CSSStyleRule} input.rule
	 * @param {string[]} input.wrappers - Grouping rule preambles, outermost first (e.g. `["@media screen"]`).
	 * @returns {void}
	 */
	matchRule() {}

	/**
	 * Contribute rule text to the flow's injected sheet, which cascades after
	 * author rules.
	 *
	 * @param {object} input
	 * @param {string[]} input.rules - Push CSS rule text onto this array.
	 * @returns {void}
	 */
	appendRules() {}

	/**
	 * Transform the full source content before measurement segments it.
	 * Reversible changes recorded via `this.stamps` unwind automatically;
	 * any other changes must be undone in `restoreContent()`.
	 *
	 * @param {object} input
	 * @param {DocumentFragment|Element} input.content
	 * @returns {void}
	 */
	prepareContent() {}

	/**
	 * Mutate the measurement DOM here (write-only phase). A geometry read
	 * during this phase can force an extra browser layout.
	 *
	 * @param {object} input
	 * @param {Element} input.root - The measurement slot.
	 * @param {number} input.segment - Measurement segment index.
	 * @param {number} input.pass - Zero-based layout pass.
	 * @returns {void}
	 */
	beforeMeasure() {}

	/**
	 * Read geometry and computed style here (read-only phase). Writes to the
	 * measurement DOM or adopted sheets can invalidate cached boxes.
	 *
	 * @param {object} input
	 * @param {Element} input.root - The measurement slot.
	 * @param {number} input.segment - Measurement segment index.
	 * @param {number} input.pass - Zero-based layout pass.
	 * @returns {void}
	 */
	afterMeasure() {}

	/**
	 * Reserve space at the fragmentainer's block edges before the main flow is
	 * laid out. Runs once for every fragmentainer except a blank page. Main-flow
	 * content starts after the total block-start reservation; content the
	 * handler composes at `inset-block-start: 0` stays at the edge.
	 *
	 * @param {object} input
	 * @param {LayoutNode} input.node - The root of the main flow.
	 * @param {ConstraintSpace} input.constraintSpace
	 * @param {PageConstraints|RegionConstraints|null} input.constraints - What the resolver
	 *   returned for this fragmentainer, such as the page's index, side and
	 *   margins. Null when the flow has no resolver.
	 * @param {BreakToken|null} input.breakToken - Incoming main-flow token: null
	 *   at the start of the flow. Its `isComplete` is true once the main content
	 *   is finished, when the fragmentainer only holds a parallel flow or pending
	 *   handler content.
	 * @param {unknown} input.breakData - The `breakData` this handler settled on
	 *   for the previous fragmentainer. Undefined on the first one, and when the
	 *   handler returned none there.
	 * @returns {Generator<LayoutRequest|LayoutRequest[], FragmentLayoutResult|null, Fragment|Fragment[]>|FragmentLayoutResult|null}
	 */
	beforeLayout() {
		return null;
	}

	/**
	 * Change how a box is laid out. Return nothing to leave it alone, `REMOVED`
	 * to take it out of the flow, or a fragment and break token for it. The first
	 * handler to return a result decides.
	 *
	 * Runs for the root and for every box in it that is laid out on its own, on
	 * every attempt. Content of a parallel flow, lines of text and inline boxes are
	 * left out, and so is what is inside a box laid out whole, such as one with
	 * `break-inside: avoid` or an image.
	 *
	 * A node moved to the next fragmentainer is placed anyway when this one would be
	 * empty without it.
	 *
	 * A size set on the fragment is written onto the box. Its content is not laid
	 * out again for a new width, so the handler answers for the height matching it.
	 * `fixedInlineSize` on a constraint space lays the content out at a width.
	 *
	 * @param {object} input
	 * @param {LayoutNode} input.node
	 * @param {LayoutNode[]} input.children - The children of the node, without
	 *   absolutely positioned and fixed ones.
	 * @param {ConstraintSpace} input.constraintSpace - The space the box is laid out
	 *   in. `fixedInlineSize` and `fixedBlockSize` are the border-box size of the
	 *   node, and `fixedBlockSize` is null when that depends on its content.
	 *   `blockOffsetInFragmentainer` is its position, block-start margin
	 *   included. `availableBlockSize` is 0 when that margin reaches the end of the
	 *   fragmentainer.
	 * @param {BreakToken|null} input.breakToken - Where the box resumes. For one a
	 *   handler moved before it started, `isBreakBefore` is `true`.
	 * @param {boolean} input.isRoot - Whether this is the root, which starts an
	 *   attempt: reset what the handler tracks per fragmentainer here. It is passed
	 *   with a complete `breakToken` once the main content is finished.
	 * @param {LayoutFunction} input.layout
	 * @returns {Generator<LayoutRequest|LayoutRequest[], NodeLayoutResult|null|void, any>|NodeLayoutResult|null|void}
	 */
	layoutNode() {}

	/**
	 * A layout `layoutNode()` was called for is not used: the box moves to the next
	 * fragmentainer after all, the box around it is laid out again to break
	 * earlier, or another handler changed it or measured it without using the result. Forget what was recorded for the box
	 * and everything inside it. When the whole fragmentainer is laid out again,
	 * the root is passed to `layoutNode()` instead.
	 *
	 * @param {object} input
	 * @param {LayoutNode} input.node
	 * @returns {void}
	 */
	discardLayout() {}

	/**
	 * Inspect a main-flow attempt with the `data` this handler returned from
	 * `beforeLayout()`. The reservation returned here is
	 * added to the one from `beforeLayout()`, and a change in it retries
	 * the fragmentainer. An omitted `data`, `breakData`, `hasPending` or
	 * `placed` keeps the value from `beforeLayout()`. When neither hook returns `breakData`,
	 * the next fragmentainer receives none.
	 *
	 * Return `{ relayout: true }` to have this fragmentainer measured and laid out
	 * again, up to three times.
	 *
	 * @param {object} input
	 * @param {Fragment} input.fragment
	 * @param {unknown} input.data - This handler's `data` from `beforeLayout()`.
	 * @param {ConstraintSpace} input.constraintSpace
	 * @param {PageConstraints|RegionConstraints|null} input.constraints - See `beforeLayout()`.
	 * @param {BreakToken|null} input.breakToken - See `beforeLayout()`.
	 * @returns {Generator<LayoutRequest|LayoutRequest[], FragmentLayoutResult|{ relayout: true }|null, Fragment|Fragment[]>|FragmentLayoutResult|{ relayout: true }|null}
	 */
	afterLayout() {
		return null;
	}

	/**
	 * Return the parallel flow this handler runs, or null.
	 *
	 * @returns {ParallelFlow|null}
	 */
	getFlow() {
		return null;
	}

	/**
	 * Inspect a finished layout pass of a flow registered for layout passes.
	 * Return source elements to revalidate, or request a structural rebuild.
	 * Set `recompose` to false when the handler updates its rendered content
	 * in place. Changes to layout still require new containers.
	 *
	 * @param {LayoutPassInput} input
	 * @returns {{ invalidate?: Element[], recompose?: boolean, rebuild?: boolean }|null}
	 */
	afterLayoutPass() {
		return null;
	}

	/**
	 * Called when the pass budget is exhausted on a handler whose latest
	 * `afterLayoutPass()` still invalidated elements. Return `{ accept: true }` to
	 * accept the unsettled layout for this handler's own work.
	 *
	 * @param {LayoutPassInput} input
	 * @returns {{ accept: true, reason?: string }|null}
	 */
	onPassLimit() {
		return null;
	}

	/**
	 * Notification that a layout settled. Fires once per completion cycle.
	 *
	 * @param {object} input
	 * @param {readonly Fragment[]} input.fragments
	 * @param {number} input.indexOffset - Absolute index of `fragments[0]`.
	 * @param {LocateFunction} input.locate
	 * @returns {void}
	 */
	afterFlow() {}

	/**
	 * Resolve a fragmentainer's render data in document order, including blank ones.
	 * Resolution can repeat when a new range or a new layout is requested.
	 * `fragmentainer` does not have its `content`, `fixedBoxes` or `flowFragments`
	 * yet; the content can be read from `fragment`.
	 * Return null to keep the placement from layout, or an object overriding
	 * `data` and/or `placed` (omitted properties keep their layout values).
	 *
	 * @param {{ fragment: Fragment, previous: Fragment|null, fragmentainer: Fragmentainer, data: unknown, placed?: Element[] }} input
	 * @returns {{ data?: unknown, placed?: Element[] }|null}
	 */
	resolveFragmentainerData() {
		return null;
	}

	/**
	 * Add handler-owned content to a non-blank `<fragment-container>`,
	 * before `ParallelFlow.compose()` and `afterRender()`.
	 *
	 * @param {object} input
	 * @param {Element} input.element - The `<fragment-container>` being built.
	 * @param {Fragmentainer} input.fragmentainer - The fragmentainer it renders.
	 * @param {unknown} input.data - Resolved handler data.
	 * @param {Element[]} [input.placed] - Local sources for this placement.
	 * @param {import("../fragmentation/clone-map.js").CloneMap} input.cloneMap
	 * @returns {void}
	 */
	renderFragment() {}

	/**
	 * Called after a `<fragment-container>` is fully built, blank pages
	 * included. A page whose layout a pass leaves unchanged is not built
	 * again, so a handler that writes changing values here corrects earlier
	 * pages itself.
	 *
	 * @param {object} input
	 * @param {Element} input.element
	 * @param {Fragmentainer} input.fragmentainer
	 * @param {unknown} input.data - Resolved handler data.
	 * @param {Element[]} [input.placed] - Local sources for this placement.
	 * @param {import("../fragmentation/clone-map.js").CloneMap} input.cloneMap
	 * @returns {void}
	 */
	afterRender() {}

	/**
	 * Called the first time a `<fragment-container>` enters a document, blank pages
	 * included. Its size and position can be read here. Changes do not affect layout.
	 *
	 * @param {object} input
	 * @param {Element} input.element
	 * @param {Fragmentainer} input.fragmentainer
	 * @param {unknown} input.data - Resolved handler data.
	 * @param {Element[]} [input.placed] - Local sources for this placement.
	 * @param {import("../fragmentation/clone-map.js").CloneMap} input.cloneMap
	 * @returns {void}
	 */
	fragmentConnected() {}

	/**
	 * Undo handler changes not recorded in `this.stamps`. Runs in reverse
	 * registration order, before `this.stamps.restore(content)`.
	 *
	 * @param {object} input
	 * @param {DocumentFragment|Element} input.content
	 * @returns {void}
	 */
	restoreContent() {}

	/**
	 * Release resources held by this instance. The registry calls it before
	 * replacing instances and when the flow is destroyed.
	 *
	 * @returns {void}
	 */
	destroy() {}
}
