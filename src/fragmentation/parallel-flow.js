import { LayoutNode } from "../layout/layout-node-base.js";
import { layoutNode } from "../layout/layout-driver.js";
import { ensureFlowContext } from "./flow-context.js";
import { ConstraintSpace, FRAGMENTATION_PAGE } from "./constraint-space.js";
import { Fragment } from "./fragment.js";
import { BlockBreakToken, isAvoidBreakValue } from "./tokens.js";

/** @import { FlowContext } from "./flow-context.js" */
/** @import { CloneMap } from "./clone-map.js" */
/** @import { CompositionNode } from "./composition-node.js" */
/** @import { PageConstraints } from "../resolvers/page-resolver.js" */
/** @import { RegionConstraints } from "../resolvers/region-resolver.js" */

/**
 * Synthetic root whose children are the flow's append-only queue. Layout
 * algorithms dispatch on this node's classification getters; all defaults
 * from LayoutNode apply (block container, no box model, no style).
 */
class FragmentationRoot extends LayoutNode {
	#queue;

	constructor(queue) {
		super();
		this.#queue = queue;
	}

	get children() {
		return this.#queue;
	}

	get debugName() {
		return "[fragmentation-root]";
	}
}

/**
 * A parallel fragmentation flow. Holds an append-only queue of layout nodes
 * that share a fragmentainer with the main flow. Each call to
 * `layoutFragmentainer` lays out as much of the queue as fits in the given
 * block space, producing a Fragment and carrying the remainder forward via
 * a BlockBreakToken.
 *
 * Domain hooks may be provided either via the `hooks` delegate object passed
 * to the constructor or by subclassing `ParallelFlow`.
 */
export class ParallelFlow {
	/** @type {LayoutNode[]} */
	#queue = [];
	#root = new FragmentationRoot(this.#queue);
	/** @type {BlockBreakToken|null} */
	#breakToken = null;
	#hooks;

	/**
	 * @param {FlowContext|null} [context] - Owning flow's context.
	 * @param {object} [hooks] - Optional delegate hooks for parallel-flow coordination.
	 * @param {(input: { constraintSpace: ConstraintSpace, constraints: PageConstraints|RegionConstraints|null }) => void} [hooks.prepareFragmentainer]
	 * @param {() => void} [hooks.releaseMeasurement]
	 * @param {(input: { constraintSpace: ConstraintSpace, breakToken: BlockBreakToken|null }) => number} [hooks.getMaxBlockSize]
	 * @param {(input: { fragment: Fragment, breakToken: BlockBreakToken|null, maxBlockSize: number }) => { children: LayoutNode[], pushForward: Element[] }} [hooks.extractChildren]
	 * @param {(input: { constraintSpace: ConstraintSpace, maxBlockSize: number }) => { availableInlineSize: number, availableBlockSize: number }} [hooks.getLayoutSpace]
	 * @param {(input: { child: LayoutNode }) => Element|null} [hooks.getAnchor]
	 * @param {(input: { fragment: Fragment, anchor: Element, breakToken: BlockBreakToken|null }) => number|null} [hooks.getBreak]
	 * @param {(input: { fragment: Fragment }) => number} [hooks.getReservation]
	 * @param {(input: { element: Element, fragment: CompositionNode, cloneMap: CloneMap, data?: unknown, placed?: Element[] }) => void} [hooks.compose]
	 */
	constructor(context = null, hooks = {}) {
		if (context) this.#root.context = context;
		this.#hooks = hooks;
	}

	/** @returns {FlowContext|null} */
	get context() {
		return this.#root.context ?? null;
	}

	/** @param {FlowContext} context */
	set context(context) {
		this.#root.context = context;
	}

	/**
	 * Prepare auxiliary measurer and page-dependent geometry. Called with
	 * `constraints: null` during measurement setup and with the resolver's result,
	 * such as `PageConstraints`, before each fragmentainer. A flow without a
	 * resolver always passes null.
	 *
	 * @param {{ constraintSpace: ConstraintSpace, constraints: PageConstraints|RegionConstraints|null }} input
	 * @returns {void}
	 */
	prepareFragmentainer(input) {
		this.#hooks.prepareFragmentainer?.(input);
	}

	/**
	 * Disconnect auxiliary measurement resources owned by this flow.
	 *
	 * @returns {void}
	 */
	releaseMeasurement() {
		this.#hooks.releaseMeasurement?.();
	}

	/**
	 * Bound the parallel flow's outer reservation.
	 *
	 * @param {object} input
	 * @param {ConstraintSpace} input.constraintSpace
	 * @param {BlockBreakToken|null} input.breakToken - The main flow's incoming
	 *   token, not this flow's own `breakToken`. Its `isComplete` is true once
	 *   the main content is finished.
	 * @returns {number}
	 */
	getMaxBlockSize(input) {
		if (this.#hooks.getMaxBlockSize) return this.#hooks.getMaxBlockSize(input);
		return Infinity;
	}

	/**
	 * Return nodes to enqueue for a main-flow fragment and anchors whose
	 * containing block should move to the next fragmentainer.
	 *
	 * @param {{ fragment: Fragment, breakToken: BlockBreakToken|null, maxBlockSize: number }} input
	 * @returns {{ children: LayoutNode[], pushForward: Element[] }}
	 */
	extractChildren(input) {
		if (this.#hooks.extractChildren) return this.#hooks.extractChildren(input);
		return { children: [], pushForward: [] };
	}

	/**
	 * Resolve the content space inside the parallel flow's outer reservation.
	 *
	 * @param {{ constraintSpace: ConstraintSpace, maxBlockSize: number }} input
	 * @returns {{ availableInlineSize: number, availableBlockSize: number }}
	 */
	getLayoutSpace(input) {
		if (this.#hooks.getLayoutSpace) return this.#hooks.getLayoutSpace(input);
		return { availableInlineSize: input.constraintSpace.availableInlineSize, availableBlockSize: input.maxBlockSize };
	}

	/**
	 * Resolve a rejected parallel-flow body to its main-flow anchor.
	 *
	 * @param {{ child: LayoutNode }} input - The body, a child of the flow's queue.
	 * @returns {Element|null}
	 */
	getAnchor(input) {
		if (this.#hooks.getAnchor) return this.#hooks.getAnchor(input);
		return input.child.element ?? null;
	}

	/**
	 * Select a main-flow extent ending before a rejected body's anchor.
	 *
	 * @param {{ fragment: Fragment, anchor: Element, breakToken: BlockBreakToken|null }} input
	 * @returns {number|null}
	 */
	getBreak(input) {
		if (this.#hooks.getBreak) return this.#hooks.getBreak(input);
		return null;
	}

	/**
	 * Include flow-owned decorations in the outer reservation.
	 *
	 * @param {{ fragment: Fragment }} input
	 * @returns {number}
	 */
	getReservation(input) {
		if (this.#hooks.getReservation) return this.#hooks.getReservation(input);
		return input.fragment.blockSize;
	}

	/**
	 * Compose the accepted parallel-flow fragment into its fragmentainer.
	 * `fragment.build(cloneMap)` returns its content, and `fragment.blockSize`
	 * is the size layout gave it.
	 *
	 * @param {{ element: Element, fragment: CompositionNode, cloneMap: CloneMap, data?: unknown, placed?: Element[] }} input
	 * @returns {void}
	 */
	compose(input) {
		this.#hooks.compose?.(input);
	}

	/**
	 * Append nodes in flow order, skipping nodes already in the queue.
	 * @param {Iterable<LayoutNode>} nodes
	 */
	enqueue(nodes) {
		if (!nodes) return;
		const size = this.#queue.length;
		for (const node of nodes) {
			if (this.#queue.indexOf(node) === -1) this.#queue.push(node);
		}
		if (this.#queue.length !== size && this.#breakToken?.hasSeenAllChildren) {
			// Appended children: the saved token describes the old queue boundary.
			// Copy it so speculative enqueue leaves earlier snapshots unchanged.
			this.#breakToken = Object.assign(new BlockBreakToken(this.#root), this.#breakToken, {
				hasSeenAllChildren: false,
				isAtBlockEnd: false,
			});
		}
	}

	/**
	 * Lay out as much of the queue as fits. Its boxes are not passed to
	 * `layoutNode()`: handlers place what they remove from the main flow, so one
	 * removed here would be composed by nothing.
	 *
	 * @param {Object} opts
	 * @param {number} opts.availableInlineSize
	 * @param {number} opts.availableBlockSize - limit on the flow's fragment
	 * @returns {{ fragment: Fragment, breakToken: BlockBreakToken|null, rejectedNode: LayoutNode|null, inputBreakToken: BlockBreakToken|null }}
	 */
	layoutFragmentainer({ availableInlineSize, availableBlockSize }) {
		const inputBreakToken = this.#breakToken;
		if (this.#queue.length === 0 || availableBlockSize <= 0) {
			const fragment = new Fragment(this.#root, 0);
			fragment.inlineSize = availableInlineSize;
			return { fragment, breakToken: null, rejectedNode: null, inputBreakToken };
		}

		const cs = new ConstraintSpace({
			availableInlineSize,
			availableBlockSize,
			fragmentainerBlockSize: availableBlockSize,
			blockFragmentationType: FRAGMENTATION_PAGE,
		});

		const { handlers } = ensureFlowContext(this.#root);
		const result = handlers.withoutNodeHandlers(() => layoutNode(this.#root, cs, inputBreakToken));

		// Drop fully-consumed items; the first childBreakToken pins the one still in progress.
		const continuing = result.breakToken?.childBreakTokens?.[0]?.node ?? null;
		const doneCount = continuing ? this.#queue.indexOf(continuing) : this.#queue.length;
		if (doneCount > 0) this.#queue.splice(0, doneCount);

		this.#breakToken = result.breakToken;

		return {
			fragment: result.fragment,
			breakToken: result.breakToken,
			rejectedNode: detectRejectedNode(result.breakToken),
			inputBreakToken,
		};
	}

	/** @returns {boolean} Whether queued content remains, including an unlaid first body. */
	get hasPending() {
		return this.#queue.length > 0 || this.#breakToken !== null;
	}

	get breakToken() {
		return this.#breakToken;
	}

	/**
	 * Capture the current state so a speculative layout pass can be undone.
	 * Paired with `restore()` for coordinator re-iteration.
	 */
	snapshot() {
		return { queue: [...this.#queue], breakToken: this.#breakToken };
	}

	/** @param {ReturnType<ParallelFlow["snapshot"]>} s - Queue and continuation before a speculative pass. */
	restore(s) {
		if (!s) return;
		this.#queue.splice(0, this.#queue.length, ...s.queue);
		this.#breakToken = s.breakToken;
	}

	destroy() {
		this.#queue.length = 0;
		this.#breakToken = null;
	}
}

/**
 * An avoided child pushed whole to the next fragmentainer asks the consumer
 * to move its anchor forward too. Ordinary break-before tokens only carry
 * queued content to the next fragmentainer.
 */
function detectRejectedNode(breakToken) {
	const children = breakToken?.childBreakTokens;
	if (!children) return null;
	for (const child of children) {
		if (child.isBreakBefore && isAvoidBreakValue(child.node.breakInside)) return child.node;
	}
	return null;
}
