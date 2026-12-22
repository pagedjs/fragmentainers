import { SourceStamps } from "../fragmentation/source-stamps.js";

/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { FlowContext } from "../fragmentation/flow-context.js" */
/** @import { FragmentFlow } from "../fragmentation/fragment-flow.js" */
/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { BreakToken } from "../fragmentation/tokens.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */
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
 */

/**
 * What the engine recorded when a handler claimed a child.
 *
 * @typedef {object} ChildClaim
 * @property {LayoutNode} child - The claimed box.
 * @property {LayoutEdges} edges - Border and padding of the box that contains it.
 * @property {ConstraintSpace} constraintSpace - The space the child would have been laid out in.
 * @property {BreakToken|null} breakToken - The child's incoming token.
 */

/**
 * Lay out one box without placing it. The boxes inside it are offered to the
 * `claimChild()` of every handler but the calling one, and the claims made
 * there are discarded.
 *
 * @callback LayoutChildFunction
 * @param {LayoutNode} child
 * @param {ConstraintSpace} constraintSpace
 * @param {BreakToken|null} [breakToken] - Token to resume from. Defaults to null.
 * @returns {{ fragment: Fragment, breakToken: BreakToken|null }}
 */

/**
 * @typedef {object} FragmentLayoutResult
 * @property {{ blockStart?: number|null, blockEnd?: number|null }|null} [reserved] - CSS pixels kept clear of main-flow content at each block edge.
 * @property {unknown} [data] - Handler data for this fragmentainer, passed to `afterFragmentLayout()` and `composeFragment()`.
 * @property {unknown} [breakData] - Handler data for the next fragmentainer's `beforeFragmentLayout()`.
 * @property {boolean} [hasPending] - Whether this handler still has deferred content needing another fragmentainer.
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
 */
export class LayoutHandler {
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
	 * @param {LayoutEdges} input.edges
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
	 * @param {LayoutChildFunction} input.layoutChild
	 * @returns {FragmentLayoutResult|null}
	 */
	beforeFragmentLayout() {
		return null;
	}

	/**
	 * Return a child to lay out before a container's own children, such as a
	 * repeated table header. All non-null results are collected in registration
	 * order; omitting `constraintSpace` defaults to unfragmented at the
	 * container's inline size.
	 *
	 * @param {object} input
	 * @param {LayoutNode} input.node - The container being laid out.
	 * @param {LayoutEdges} input.edges
	 * @param {ConstraintSpace} input.constraintSpace
	 * @param {BreakToken|null} input.breakToken
	 * @returns {{ child: LayoutNode, constraintSpace?: ConstraintSpace, isRepeated?: boolean }|null}
	 */
	beforeChildren() {
		return null;
	}

	/**
	 * Remove a block child from normal flow. The first truthy result wins, and
	 * the engine records the input under this handler's claims for the attempt.
	 * Claims are dropped when the attempt, or the layout they were made in, is
	 * discarded. Content of a parallel flow is not offered.
	 *
	 * While a handler lays out a box with `layoutChild()`, from this or any other
	 * hook, it is not offered the boxes inside; other handlers are.
	 *
	 * @param {object} input
	 * @param {LayoutNode} input.child
	 * @param {LayoutEdges} input.edges - Border and padding of the child's container.
	 * @param {ConstraintSpace} input.constraintSpace - The space the child would be
	 *   laid out in. `blockOffsetInFragmentainer` is the child's position, block-start
	 *   margin included. `availableBlockSize` is 0 when that margin reaches the end
	 *   of the fragmentainer.
	 * @param {BreakToken|null} input.breakToken - The child's incoming token.
	 * @param {LayoutChildFunction} input.layoutChild
	 * @returns {boolean}
	 */
	claimChild() {
		return false;
	}

	/**
	 * Inspect a main-flow attempt with this handler's claims and the `data` it
	 * returned from `beforeFragmentLayout()`. The reservation returned here is
	 * added to the one from `beforeFragmentLayout()`, and a change in it retries
	 * the fragmentainer. An omitted `data`, `breakData` or `hasPending` keeps the
	 * value from `beforeFragmentLayout()`. When neither hook returns `breakData`,
	 * the next fragmentainer receives none.
	 *
	 * @param {object} input
	 * @param {Fragment} input.fragment
	 * @param {ChildClaim[]} input.claims - Children this handler claimed during the attempt.
	 * @param {unknown} input.data - This handler's `data` from `beforeFragmentLayout()`.
	 * @param {ConstraintSpace} input.constraintSpace
	 * @param {PageConstraints|RegionConstraints|null} input.constraints - See `beforeFragmentLayout()`.
	 * @param {BreakToken|null} input.breakToken - See `beforeFragmentLayout()`.
	 * @param {LayoutChildFunction} input.layoutChild
	 * @returns {FragmentLayoutResult|null}
	 */
	afterFragmentLayout() {
		return null;
	}

	/**
	 * Return the parallel flow this handler runs, or null.
	 *
	 * @returns {FragmentFlow|null}
	 */
	getFlow() {
		return null;
	}

	/**
	 * Inspect a finished layout pass of a flow registered for layout passes.
	 * Return source elements to revalidate, or request a structural rebuild.
	 *
	 * @param {LayoutPassInput} input
	 * @returns {{ invalidate?: Element[], rebuild?: boolean }|null}
	 */
	afterPass() {
		return null;
	}

	/**
	 * Called when the pass budget is exhausted on a handler whose latest
	 * `afterPass()` still invalidated elements. Return `{ accept: true }` to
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
	afterLayout() {}

	/**
	 * Called once before the first selected fragmentainer of a context is
	 * composed.
	 *
	 * @param {object} input
	 * @param {number} input.fromIndex - Absolute index of the first selected element.
	 * @param {number} input.indexOffset - Absolute index of `fragments[0]`.
	 * @param {readonly Fragment[]} input.fragments - Available layout, including any retained prefix.
	 * @param {LocateFunction} input.locate - Lookup over `fragments` with absolute indexes.
	 * @returns {void}
	 */
	beforeComposition() {}

	/**
	 * Compose handler-owned content into a non-blank `<fragment-container>`,
	 * before `FragmentFlow.compose()` and `afterCompose()`.
	 *
	 * @param {object} input
	 * @param {Element} input.element - The `<fragment-container>` being composed.
	 * @param {Fragment} input.fragment - The fragment it composes.
	 * @param {ChildClaim[]} input.claims - Children this handler claimed in the settled layout.
	 * @param {unknown} input.data - Settled `data` for this fragmentainer.
	 * @returns {void}
	 */
	composeFragment() {}

	/**
	 * Called after a `<fragment-container>` is fully composed, blank pages
	 * included.
	 *
	 * @param {object} input
	 * @param {Element} input.element
	 * @param {Fragment} input.fragment
	 * @returns {void}
	 */
	afterCompose() {}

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
