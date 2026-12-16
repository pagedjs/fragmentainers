/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { FlowContext } from "../fragmentation/flow-context.js" */
/** @import { FragmentFlow } from "../fragmentation/fragment-flow.js" */
/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { BreakToken } from "../fragmentation/tokens.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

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
 * @typedef {object} ComposeInput
 * @property {Element} element - The `<fragment-container>` being composed.
 * @property {Fragment} fragment - The fragment it composes.
 * @property {{ sheets: CSSStyleSheet[] }|null} contentStyles - The flow's measured content styles.
 */

/**
 * @callback ComposeCallback
 * @param {ComposeInput} input
 * @returns {void}
 */

/**
 * @typedef {object} ContentReservation
 * @property {number|null} [reservedBlockStart] - CSS pixels reserved at the block-start edge.
 * @property {number|null} [reservedBlockEnd] - CSS pixels reserved at the block-end edge.
 * @property {ComposeCallback|null} [compose] - Runs once the fragment is composed.
 */

/**
 * @typedef {object} LayoutPassInput
 * @property {number} pass - Zero-based pass that just finished.
 * @property {number} fromIndex - Absolute index the pass restarted from.
 * @property {readonly Fragment[]} fragments - The settled fragments.
 * @property {LocateFunction} locate - Lookup over `fragments`.
 */

/**
 * Base lifecycle contract for layout handlers. Hooks receive one object of
 * named values; every hook is optional. Stages run in the order listed:
 * configuration, stylesheets, source, measurement, main layout, document
 * passes, completion, composition and cleanup.
 *
 * The registry constructs each handler with the owning flow's context and
 * calls `init()` once construction is complete, so field initializers can
 * read `this.context`.
 *
 * @returns {LayoutHandler} Layout handler instance
 */
export class LayoutHandler {
	/**
	 * @param {FlowContext|null} [context] - Owning flow context. Handlers that
	 *   create layout nodes or parallel flows hand it on to them.
	 */
	constructor(context = null) {
		/** @type {FlowContext|null} */
		this.context = context;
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
	 * Reset state accumulated by a previous rule walk.
	 *
	 * @returns {void}
	 */
	resetRules() {}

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
	 * author rules. `context.styles` is available from here on; once every
	 * handler has contributed, it is replaced by a new array that includes
	 * the injected sheet.
	 *
	 * @param {object} input
	 * @param {string[]} input.rules - Push CSS rule text onto this array.
	 * @returns {void}
	 */
	appendRules() {}

	/**
	 * Transform the full source content before measurement segments it.
	 * Every change made here must be undone by `restoreContent()`.
	 *
	 * @param {object} input
	 * @param {DocumentFragment|Element} input.content
	 * @returns {void}
	 */
	prepareContent() {}

	/**
	 * Undo this handler's `prepareContent()` and measurement changes on the
	 * reassembled source. Runs once, in reverse registration order, before a
	 * structural rebuild and at destruction. Author edits since preparation
	 * stand: restore at a moved node's new location and skip a deleted one.
	 *
	 * @param {object} input
	 * @param {DocumentFragment|Element} input.content
	 * @returns {void}
	 */
	restoreContent() {}

	/**
	 * Size auxiliary measurers. Called whenever the engine sizes the
	 * measurement container: at setup, before each arrangement's reflow and at
	 * the start of every fragmentainer. Region and custom resolvers give setup
	 * no space, so the first call may be the first fragmentainer's.
	 *
	 * @param {object} input
	 * @param {ConstraintSpace} input.constraintSpace
	 * @returns {void}
	 */
	applyConstraintSpace() {}

	/**
	 * The arrangement's write phase, before the one reflow layout's geometry
	 * reads depend on. Mutate the measurement DOM here; a geometry read forces
	 * a layout of its own in the middle of the batch. A segment may be
	 * arranged more than once.
	 *
	 * @param {object} input
	 * @param {Element} input.root - The measurement slot.
	 * @param {number} input.segment - Measurement segment index.
	 * @param {number} input.pass - Zero-based layout pass.
	 * @returns {void}
	 */
	beforeMeasurement() {}

	/**
	 * The arrangement's read phase. The live DOM is styled; read geometry and
	 * computed style here without writing to the DOM or adopted sheets.
	 *
	 * @param {object} input
	 * @param {Element} input.root - The measurement slot.
	 * @param {number} input.segment - Measurement segment index.
	 * @param {number} input.pass - Zero-based layout pass.
	 * @returns {void}
	 */
	afterMeasurement() {}

	/**
	 * Disconnect auxiliary measurement resources. Called once per measurement
	 * attachment: at completion, early iterator exit, explicit release,
	 * rebuild and destruction. A reflow may reconnect them.
	 *
	 * @returns {void}
	 */
	releaseMeasurement() {}

	/**
	 * Reserve space at the fragmentainer's block edges before the main flow
	 * is laid out. Omitted or null amounts count as zero.
	 *
	 * @param {object} input
	 * @param {LayoutNode} input.rootNode
	 * @param {ConstraintSpace} input.constraintSpace
	 * @param {BreakToken|null} input.breakToken - Incoming main-flow token.
	 * @param {(node: LayoutNode, space: ConstraintSpace) => { fragment: Fragment }} input.layoutChild
	 * @returns {ContentReservation|null}
	 */
	beforeContentLayout() {
		return null;
	}

	/**
	 * Remove a block child from normal flow. The first truthy result wins.
	 *
	 * @param {object} input
	 * @param {LayoutNode} input.node
	 * @returns {boolean}
	 */
	claim() {
		return false;
	}

	/**
	 * Return a child to lay out before a container's own children, such as a
	 * repeated table header. The first non-null result wins.
	 *
	 * @param {object} input
	 * @param {LayoutNode} input.node
	 * @param {ConstraintSpace} input.constraintSpace
	 * @param {BreakToken|null} input.breakToken
	 * @returns {{ node: LayoutNode, constraintSpace: ConstraintSpace, isRepeated?: boolean }|null}
	 */
	beforeChildren() {
		return null;
	}

	/**
	 * Inspect a main-flow attempt and request additional block-end space. A
	 * changed total retries the fragmentainer; callbacks from rejected
	 * attempts are discarded. The outgoing token is `fragment.breakToken`.
	 *
	 * @param {object} input
	 * @param {Fragment} input.fragment
	 * @param {ConstraintSpace} input.constraintSpace
	 * @param {BreakToken|null} input.breakToken - Incoming main-flow token.
	 * @returns {{ reservedBlockEnd?: number|null, compose?: ComposeCallback|null }|null}
	 */
	afterContentLayout() {
		return null;
	}

	/**
	 * Called before an extra layout pass re-lays fragmentainers.
	 *
	 * @param {object} input
	 * @param {number} input.pass
	 * @param {number} input.fromIndex
	 * @returns {void}
	 */
	beforeLayoutPass() {}

	/**
	 * Inspect a finished layout pass of a flow registered for layout passes.
	 * Return source elements to revalidate, or request a structural rebuild.
	 *
	 * @param {LayoutPassInput} input
	 * @returns {{ invalidate?: Element[], rebuild?: boolean }|null}
	 */
	afterLayoutPass() {
		return null;
	}

	/**
	 * Called when the pass budget is exhausted on a handler whose latest
	 * `afterLayoutPass()` still invalidated elements. Return `{ accept: true }`
	 * to accept the unsettled layout for this handler's own work.
	 *
	 * @param {LayoutPassInput} input
	 * @returns {{ accept: true, reason?: string }|null}
	 */
	onPassLimit() {
		return null;
	}

	/**
	 * Notification that a layout settled. Fires once per completion cycle:
	 * during streaming before the last page is composed, otherwise before the
	 * first. Early exit, failed settlement and destruction never fire it.
	 *
	 * @param {object} input
	 * @param {readonly Fragment[]} input.fragments
	 * @param {LocateFunction} input.locate
	 * @returns {void}
	 */
	afterLayout() {}

	/**
	 * Return sheets for the flow's scoped stylesheet.
	 *
	 * @returns {CSSStyleSheet[]}
	 */
	getAdoptedSheets() {
		return [];
	}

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
	 * Release resources held by this instance. The registry calls it before
	 * replacing instances and when the flow is destroyed.
	 *
	 * @returns {void}
	 */
	destroy() {}

	/**
	 * Return the parallel flow this handler runs, or null.
	 *
	 * @returns {FragmentFlow|null}
	 */
	getFlow() {
		return null;
	}

	/**
	 * Prepare page-dependent parallel-flow geometry before measurement reads.
	 *
	 * @param {object} input
	 * @param {ConstraintSpace} input.constraintSpace
	 * @param {object|null} input.constraints - Resolved page or region metadata.
	 * @returns {void}
	 */
	prepareFragmentainer() {}

	/**
	 * Bound the parallel flow's outer reservation.
	 *
	 * @param {object} input
	 * @param {ConstraintSpace} input.constraintSpace
	 * @param {boolean} input.continuationOnly - Whether only queued parallel content remains.
	 * @returns {number}
	 */
	getFlowCap() {
		return Infinity;
	}

	/**
	 * Return the nodes to enqueue for a main-flow fragment, and anchors whose
	 * containing block should move to the next fragmentainer.
	 *
	 * @param {object} input
	 * @param {Fragment} input.fragment - The main-flow attempt.
	 * @param {BreakToken|null} input.breakToken - Incoming main-flow token.
	 * @param {number} input.cap - Resolved block-size cap for the flow.
	 * @returns {{ children: LayoutNode[], pushForward: Element[] }}
	 */
	extractFlowChildren() {
		return { children: [], pushForward: [] };
	}

	/**
	 * Resolve a rejected parallel-flow body to its main-flow anchor.
	 *
	 * @param {object} input
	 * @param {LayoutNode} input.node
	 * @returns {Element|null}
	 */
	getFlowAnchor({ node }) {
		return node.element ?? null;
	}

	/**
	 * Select a main-flow extent ending before a rejected body's anchor.
	 *
	 * @param {object} input
	 * @param {Fragment} input.fragment - The main-flow attempt.
	 * @param {Element} input.anchor
	 * @param {BreakToken|null} input.breakToken - Incoming main-flow token.
	 * @returns {number|null} Extent in CSS pixels, zero when no earlier break
	 *   can progress, or null to push the anchor's block ancestor instead.
	 */
	getFlowBreak() {
		return null;
	}

	/**
	 * Resolve the content space inside the parallel flow's outer reservation.
	 *
	 * @param {object} input
	 * @param {ConstraintSpace} input.constraintSpace
	 * @param {number} input.cap - Maximum outer extent.
	 * @returns {{ availableInlineSize: number, availableBlockSize: number }}
	 */
	getFlowLayoutSpace({ constraintSpace, cap }) {
		return { availableInlineSize: constraintSpace.availableInlineSize, availableBlockSize: cap };
	}

	/**
	 * Include flow-owned decorations in the outer reservation.
	 *
	 * @param {object} input
	 * @param {Fragment} input.fragment - The parallel-flow fragment.
	 * @returns {number}
	 */
	getFlowReservation({ fragment }) {
		return fragment.blockSize;
	}

	/**
	 * Build the accepted parallel-flow fragment into its fragmentainer.
	 *
	 * @param {object} input
	 * @param {Element} input.element - The `<fragment-container>`.
	 * @param {Fragment} input.fragment - The parallel-flow fragment.
	 * @param {BreakToken|null} input.breakToken - The parallel flow's incoming token.
	 * @returns {void}
	 */
	composeFlowFragment() {}
}
