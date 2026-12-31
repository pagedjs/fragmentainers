import { LayoutRequest } from "../layout/layout-request.js";

/** @import { LayoutHandler } from "./handler.js" */
/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */
/** @import { NodeLayout, OfferedBox } from "./registry.js" */

/**
 * What `layoutNode()` receives. Most handlers only look at the node, so
 * `layout()` is made when one reads it.
 */
class NodeInput {
	#layout = null;
	/** @type {LayoutRequest|null} */
	#request = null;

	/**
	 * @param {OfferedBox} box
	 * @param {ConstraintSpace} constraintSpace
	 */
	constructor({ node, breakToken, isRoot = false }, constraintSpace) {
		this.node = node;
		this.constraintSpace = constraintSpace;
		// A break before the box that the engine made starts it here.
		this.breakToken = breakToken?.isBreakBefore && !breakToken.isDeferred ? null : breakToken;
		this.isRoot = isRoot;
	}

	/** @returns {import("./handler.js").LayoutFunction} */
	get layout() {
		return (this.#layout ??= ({ constraintSpace = this.constraintSpace } = {}) => {
			if (this.#request) throw new Error("layoutNode() called layout() twice");
			this.#request = new LayoutRequest(this.node, constraintSpace);
			return this.#request;
		});
	}

	/** What `layout()` returned, or null when the handler did not call it. */
	static requestOf(input) {
		return input.#request;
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
 *   What yielding `layout()` returned and its sizes at the time, or null when it was not called.
 * @returns {void}
 */
function recordHandlerSize(fragment, laidOut) {
	const { node, blockSize, inlineSize } = fragment;
	const before = fragment === laidOut?.fragment ? laidOut : null;
	if (blockSize !== before?.blockSize) fragment.isBlockSizeSet = true;
	if (inlineSize !== (before?.inlineSize ?? 0)) {
		const insets = node.boxSizing === "border-box" ? 0 : node.edges.inline;
		fragment.cssInlineSize = Math.max(0, inlineSize - insets);
	}
}

/**
 * A layout hook that yields nothing can be a plain method.
 *
 * @param {unknown} returned - What calling the hook gave: a generator, or its result
 * @returns {Generator<LayoutRequest|LayoutRequest[], any, any>}
 */
export function toGenerator(returned) {
	if (typeof returned?.next === "function") return returned;
	// eslint-disable-next-line require-yield
	return (function* () { return returned; })();
}

/**
 * Notify handlers that a layout was discarded. A handler replacing the
 * result of `yield layout()` keeps its own state for the replacement.
 *
 * @param {LayoutHandler[]} handlers
 * @param {LayoutNode} node
 * @param {number} [start] - First handler after the one replacing the layout.
 * @returns {void}
 */
export function discardLayout(handlers, node, start = 0) {
	for (let i = start; i < handlers.length; i++) {
		handlers[i].discardLayout({ node });
	}
}

/**
 * Offer a box to each handler until one supplies its layout. Yielding
 * `layout()` delegates the same box to the remaining handlers.
 *
 * @param {LayoutHandler[]} handlers - Handlers that implement `layoutNode()`.
 * @param {Set<LayoutNode>} placedNodes - Nodes that must stay in this fragmentainer.
 * @param {OfferedBox} box
 * @param {(box: OfferedBox, constraintSpace: ConstraintSpace) => NodeLayout} run - Engine layout.
 * @param {number} [start] - First handler to offer the box.
 * @param {ConstraintSpace} [constraintSpace] - Space passed to `layout()`.
 * @returns {Generator<LayoutRequest|LayoutRequest[], NodeLayout|null, Fragment|Fragment[]>}
 */
export function* runNodeHandlers(handlers, placedNodes, box, run, start = 0, constraintSpace = box.constraintSpace) {
	for (let i = start; i < handlers.length; i++) {
		const handler = handlers[i];
		const input = new NodeInput(box, constraintSpace);
		const hook = toGenerator(handler.layoutNode(input));
		/** @type {NodeLayout|null} */
		let inner = null;
		let size = null;
		let step = hook.next();
		while (!step.done) {
			const work = step.value;
			const layoutRequest = NodeInput.requestOf(input);
			const isLayout = layoutRequest !== null && work === layoutRequest;
			let answer;
			try {
				if (isLayout && inner) throw new Error("layoutNode() yielded layout() twice");
				if (layoutRequest !== null && Array.isArray(work) && work.includes(layoutRequest)) {
					throw new TypeError("layoutNode() must yield layout() on its own");
				}
				answer = isLayout
					? (yield* runNodeHandlers(handlers, placedNodes, box, run, i + 1, work.constraintSpace)) ?? run(box, work.constraintSpace)
					: yield work;
			} catch (error) {
				step = hook.throw(error);
				continue;
			}
			if (!isLayout) {
				step = hook.next(answer);
				continue;
			}
			inner = answer;
			// The container breaks before the box, so the hook ends here.
			if (inner.isPushed) {
				hook.return();
				return inner;
			}
			const { fragment, breakToken } = inner;
			size = fragment && { fragment, blockSize: fragment.blockSize, inlineSize: fragment.inlineSize };
			step = hook.next({ fragment, breakToken });
		}
		const result = step.value;
		if (result == null) {
			if (inner) {
				throw new TypeError(`${handler.constructor.name}.layoutNode() yielded layout() but returned nothing`);
			}
			continue;
		}
		checkNodeResult(handler, box, result);
		const { fragment, breakToken: outgoing = null } = result;
		if (fragment) {
			if (inner && !inner.fragment) discardLayout(handlers, box.node, i + 1);
			recordHandlerSize(fragment, size);
			fragment.breakToken = outgoing;
			return { ...inner, fragment, breakToken: outgoing };
		}
		if (outgoing && placedNodes.has(box.node)) {
			if (inner) return inner;
			continue;
		}
		// A later handler left the box out, and this one agrees.
		if (inner && !inner.fragment && !inner.breakToken === !outgoing) return inner;
		if (inner) discardLayout(handlers, box.node, i + 1);
		return { fragment: null, breakToken: outgoing };
	}
	return null;
}
