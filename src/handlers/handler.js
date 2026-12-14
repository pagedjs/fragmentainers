/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { FlowContext } from "../fragmentation/flow-context.js" */
/** @import { FragmentFlow } from "../fragmentation/fragment-flow.js" */
/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { BreakToken } from "../fragmentation/tokens.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

/**
 * Base lifecycle contract for layout handlers.
 *
 * @returns {LayoutHandler} Layout handler instance
 */
export class LayoutHandler {
	/**
	 * @overload
	 * Called on the fresh instance a flow creates at layout
	 * initialization. Handlers use this for feature detection and for
	 * reading options that affect their behavior.
	 *
	 * @param {Object} [options] - Fragmenter options. `isPageBased` is true
	 *   for a supplied or automatically created `PageResolver`.
	 * @param {FlowContext} [context] -
	 *   The owning flow's context: `handlers` (this registry), `cloneMap`
	 *   (composed clone → source), `flow`. Handlers that create layout
	 *   nodes or parallel flows must hand it on to them.
	 * @returns {void}
	 */
	init() {}

	/**
	 * @overload
	 * @param {LayoutNode} node
	 * @returns {boolean} Whether block layout should skip this child.
	 */
	claim() {
		return false;
	}

	/**
	 * Reset state accumulated from a previous matchRule pass.
	 * Called by processRules() before the walk begins.
	 */
	resetRules() {}

	/**
	 * @overload
	 * Called once per leaf CSSStyleRule during the centralized rule walk.
	 * Handlers override this to inspect CSS rules and accumulate state
	 * (e.g. selectors for elements they need to claim).
	 *
	 * @param {CSSStyleRule} rule — a style rule with .selectorText and .style
	 * @param {{ wrappers: string[] }} context — grouping rule preambles (e.g. ["@media screen"])
	 * @returns {void}
	 */
	matchRule() {}

	/**
	 * @overload
	 * Push CSS rule strings to be inserted into a shared stylesheet.
	 * Called once after the rule walk completes. The registry calls
	 * sheet.insertRule() for each string in the array.
	 *
	 * @param {string[]} rules — push CSS rule text strings to this array
	 * @returns {void}
	 */
	appendRules() {}

	/**
	 * @overload
	 * Reserve space at the block edges before laying out the main flow.
	 *
	 * @param {LayoutNode} rootNode
	 * @param {ConstraintSpace} constraintSpace
	 * @param {BreakToken|null} breakToken
	 * @param {Function} layoutChild
	 * @returns {{reservedBlockStart: number, reservedBlockEnd: number, afterRender?: Function|null}}
	 */
	layout() {
		return { reservedBlockStart: 0, reservedBlockEnd: 0, afterRender: null };
	}

	/**
	 * @overload
	 * Return a child to lay out before the container's own children, such
	 * as a repeated table header. The first non-null result wins.
	 *
	 * @param {LayoutNode} node
	 * @param {ConstraintSpace} constraintSpace
	 * @param {BreakToken|null} breakToken
	 * @returns {{node: LayoutNode, constraintSpace: ConstraintSpace, isRepeated?: boolean}|null}
	 */
	beforeChildren() {
		return null;
	}

	/**
	 * @overload
	 * Called before measurement begins, after CSS rules have been processed
	 * and before the measurer segments top-level content. Handlers can mutate
	 * the source content or mark elements for measurement-specific behavior.
	 *
	 * @param {DocumentFragment|Element} content — the full content root
	 * @returns {void}
	 */
	prepareContent() {}

	/**
	 * @overload
	 * Called whenever the engine sizes the measurement container: at setup,
	 * before the reflow the arrangement's writes ride, and at the start of
	 * every fragmentainer, before its geometry reads. A handler that keeps an
	 * auxiliary measurer sizes it here so the write shares that flush; a
	 * `<content-measure>` ignores an unchanged inline size, so the steady
	 * state costs nothing. Region and custom resolvers give setup no space,
	 * so the first call may be the first fragmentainer's.
	 *
	 * @param {ConstraintSpace} constraintSpace
	 * @returns {void}
	 */
	applyConstraintSpace() {}

	/**
	 * @overload
	 * Called after the active content has been injected into the measurement
	 * container, before the one reflow that layout's geometry reads depend on.
	 * This is the arrangement's write phase: handlers mutate the DOM here
	 * (materialize synthetic elements, stamp attributes, attach an auxiliary
	 * measurer) and every write rides that reflow. A geometry read here —
	 * offsetHeight, getBoundingClientRect() — forces a layout of its own in
	 * the middle of the batch. The flow's inline size arrives through
	 * applyConstraintSpace, which fires before this hook.
	 *
	 * @param {Element} contentRoot — the measurement slot element
	 * @returns {void}
	 */
	beforeMeasurement() {}

	/**
	 * @overload
	 * Called after the measurement container is fully set up (content
	 * injected, pseudo-elements materialized, styles resolved). The
	 * live DOM is available for getComputedStyle() queries.
	 *
	 * Handlers can probe the DOM and build internal state such as
	 * generated stylesheets. Must not modify the DOM or adopted
	 * stylesheets (to avoid measurer reflow).
	 *
	 * @param {Element} contentRoot — the measurement slot element
	 * @param {{ pass: number, segment: number }} context
	 * @returns {void}
	 */
	afterMeasurementSetup() {}

	/**
	 * @overload
	 * Called before a deferred layout pass re-lays fragmentainers.
	 *
	 * @param {{ pass: number, fromIndex: number }} context
	 * @returns {void}
	 */
	beforeLayoutPass() {}

	/**
	 * @overload
	 * Called after layout reaches the end of the flow.
	 *
	 * @param {{ pass: number, fromIndex: number, fragments: readonly Fragment[], locate: Function }} context
	 * @returns {{ invalidate?: Element[], rebuild?: boolean }|null}
	 */
	afterLayoutPass() {
		return null;
	}

	/**
	 * @overload
	 * Called when the registered pass budget is exhausted.
	 *
	 * @param {{ pass: number, fromIndex: number, fragments: readonly Fragment[], locate: Function }} context
	 * @returns {{ accept: true, reason?: string }|null}
	 */
	onPassLimit() {
		return null;
	}

	/**
	 * Return sheets for the flow's scoped stylesheet.
	 *
	 * @returns {CSSStyleSheet[]}
	 */
	getAdoptedSheets() {
		return [];
	}

	/**
	 * @overload
	 * Called after content layout completes for a fragmentainer.
	 * Handlers can inspect the resulting fragment and request additional
	 * block-end space (e.g., for footnotes). Returning a different
	 * reservedBlockEnd than what was used triggers a re-layout.
	 *
	 * @param {Fragment} fragment
	 * @param {ConstraintSpace} constraintSpace
	 * @param {BreakToken|null} inputBreakToken
	 * @returns {{ reservedBlockEnd: number, afterRender: Function|null }|null}
	 */
	afterContentLayout() {
		return null;
	}

	/**
	 * Return a FragmentFlow instance if this handler runs a parallel flow
	 * (footnotes, sidenotes, etc.). Return null for handlers without a flow.
	 *
	 * @returns {FragmentFlow|null}
	 */
	getFlow() {
		return null;
	}

	/**
	 * @overload
	 * Per-fragmentainer hook: return the LayoutNodes to enqueue into this
	 * handler's flow for the page just laid out by the main flow, plus any
	 * elements whose containing block should be pushed to the next page.
	 *
	 * @param {Fragment} mainFragment
	 * @param {BreakToken|null} mainInputBreakToken
	 * @param {number} cap — resolved block-size cap for the flow
	 * @returns {{ children: LayoutNode[], pushForward: Element[] }}
	 */
	extractFlowChildren() {
		return { children: [], pushForward: [] };
	}

	/**
	 * Resolve a rejected parallel-flow body to its anchor in the main flow.
	 *
	 * @param {LayoutNode} node
	 * @returns {Element|null}
	 */
	getFlowAnchor(node) {
		return node.element ?? null;
	}

	/**
	 * @overload
	 * Select a main-flow extent ending before a rejected body's anchor.
	 * @param {Fragment} mainFragment
	 * @param {Element} anchor
	 * @param {BreakToken|null} inputBreakToken
	 * @returns {number|null} Extent, zero when no earlier break can progress, or null for block-ancestor fallback.
	 */
	getFlowBreak() {
		return null;
	}

	/**
	 * @overload
	 * Prepare page-dependent parallel-flow geometry before layout reads.
	 * @param {ConstraintSpace} constraintSpace
	 * @param {object|null} constraints - Resolved page or region metadata.
	 * @returns {void}
	 */
	prepareFragmentainer() {}

	/**
	 * Resolve the content space inside a parallel flow's outer reservation.
	 * @param {ConstraintSpace} constraintSpace
	 * @param {number} cap - Maximum outer extent.
	 * @returns {{availableInlineSize: number, availableBlockSize: number}}
	 */
	getFlowLayoutSpace(constraintSpace, cap) {
		return { availableInlineSize: constraintSpace.availableInlineSize, availableBlockSize: cap };
	}

	/**
	 * Include flow-owned decorations in its fragmentainer reservation.
	 * @param {Fragment} fragment
	 * @returns {number}
	 */
	getFlowReservation(fragment) {
		return fragment.blockSize;
	}

	/**
	 * @overload
	 * Cap on the flow's outer block-size contribution to the fragmentainer.
	 * Returning Infinity (default) lets the flow take whatever it needs.
	 *
	 * @param {ConstraintSpace} constraintSpace
	 * @param {{continuationOnly?: boolean}} [options] Whether only queued parallel content remains.
	 * @returns {number}
	 */
	getFlowCap() {
		return Infinity;
	}

	/**
	 * @overload
	 * Compose the flow's Fragment into the fragmentainer wrapper. Called
	 * once per page after the main fragment is composed.
	 *
	 * @param {Element} wrapper
	 * @param {Fragment} flowFragment
	 * @param {BreakToken|null} flowInputBreakToken
	 * @returns {void}
	 */
	composeFlowFragment() {}

	/**
	 * @overload
	 * Called once before composing the first selected element of a context.
	 *
	 * @param {object} context
	 * @param {number} context.fromIndex - Absolute index of the first selected element.
	 * @param {Fragment[]} context.fragments - Full layout including any retained prefix.
	 * @param {number} context.indexOffset - Absolute index of `fragments[0]`.
	 * @returns {void}
	 */
	beforeComposition() {}

	/**
	 * @overload
	 * Called after a fragment-container has been fully composed. Engine-owned
	 * properties, fragment content, and afterRender callbacks are complete.
	 *
	 * @param {Element} element
	 * @param {Fragment} fragment
	 * @returns {void}
	 */
	afterCompose() {}

	/**
	 * Clean up any resources held by this handler instance.
	 * Called by the registry before replacing instances on re-init.
	 */
	destroy() {}
}
