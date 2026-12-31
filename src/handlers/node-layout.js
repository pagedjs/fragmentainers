import { LayoutHandler } from "./handler.js";
import { LayoutRequest } from "../layout/layout-request.js";
import { ConstraintSpace } from "../fragmentation/constraint-space.js";
import { Fragment } from "../fragmentation/fragment.js";
import { FragmentResult } from "../fragmentation/fragment-result.js";
import { BlockBreakToken, BreakToken } from "../fragmentation/tokens.js";
import { cssInlineSize } from "../layout/layout-helpers.js";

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
	#space;
	#ownSpace = null;

	/**
	 * @param {OfferedBox} box
	 * @param {ConstraintSpace} constraintSpace
	 */
	constructor({ node, breakToken, isRoot = false }, constraintSpace) {
		this.node = node;
		this.#space = constraintSpace;
		// A break before the box that the engine made starts it here.
		this.breakToken = breakToken?.isBreakBefore && !breakToken.isDeferred ? null : breakToken;
		this.isRoot = isRoot;
	}

	/** @returns {ConstraintSpace} */
	get constraintSpace() {
		return (this.#ownSpace ??= this.isRoot || !this.node.element ? this.#space : this.#readSpace());
	}

	// The engine passes on the inline size of an ancestor. A handler receives
	// the border-box size of the node, as in CSS Layout API §4.4.
	#readSpace() {
		const { inlineSize } = this.node;
		const { specified, min, max } = this.node.resolvedBlockSizeLimits();
		const space = new ConstraintSpace({ ...this.#space, availableInlineSize: inlineSize });
		// A space made for a child by spreading this one leaves out its fixed sizes.
		Object.defineProperties(space, {
			fixedInlineSize: { value: inlineSize, enumerable: false },
			fixedBlockSize: {
				value: this.#space.fixedBlockSize ?? (specified === null ? null : Math.max(min, Math.min(specified, max))),
				enumerable: false,
			},
		});
		return space;
	}

	/** @returns {LayoutNode[]} The children in flow and the floats, without the boxes the engine positions. */
	get children() {
		return this.node.children.filter(({ position }) => position !== "absolute" && position !== "fixed");
	}

	/** The fixed sizes of the space a handler received do not apply to a box it passes that space on to. */
	#restoreSpace(request) {
		if (request.constraintSpace !== this.#ownSpace) return request;
		request.constraintSpace = request.node === this.node ? this.#space : new ConstraintSpace(this.#ownSpace);
		return request;
	}

	/**
	 * @param {NodeInput} input
	 * @param {LayoutRequest|LayoutRequest[]} work
	 */
	static restoreSpaces(input, work) {
		for (const request of [work].flat()) input.#restoreSpace(request);
	}

	/** @returns {import("./handler.js").LayoutFunction} */
	get layout() {
		return (this.#layout ??= ({ constraintSpace = this.#space } = {}) => {
			if (this.#request) throw new Error("layoutNode() called layout() twice");
			this.#request = this.#restoreSpace(new LayoutRequest(this.node, constraintSpace));
			return this.#request;
		});
	}

	/** What `layout()` returned, or null when the handler did not call it. */
	static requestOf(input) {
		return input.#request;
	}
}

/** @param {FragmentResult} result */
function createFragment({ node, inlineSize, blockSize, childFragments, multicolData, data }) {
	const fragment = new Fragment(node, blockSize, childFragments);
	fragment.multicolData = multicolData;
	fragment.data = data;
	fragment.inlineSize = inlineSize;
	return fragment;
}

const RESULT_OPTIONS = ["autoBlockSize", "blockSize", "inlineSize", "childFragments", "multicolData", "data"];

/**
 * Read what `layoutNode()` returned: a layout of the box, or how it moves.
 *
 * @param {LayoutHandler} handler
 * @param {OfferedBox} box
 * @param {NodeInput} input - What the hook received
 * @param {object} result
 * @param {Fragment|null} laidOut - What `layout()` gave the handler
 * @returns {{ fragment: Fragment|null, breakToken: BreakToken|null, hasInlineSize: boolean, isOwnResult: boolean }}
 * @throws {TypeError} when it is not a result for the box
 */
function readNodeResult(handler, box, input, result, laidOut) {
	const { node, isRoot } = box;
	const hook = `${handler.constructor.name}.layoutNode()`;
	let { fragment, breakToken = fragment?.breakToken ?? null } = result;
	let hasInlineSize = false;
	let isOwnResult = false;
	if (result instanceof FragmentResult || (!("fragment" in result) && RESULT_OPTIONS.some((name) => name in result))) {
		const own = result instanceof FragmentResult ? result : new FragmentResult(node, result, input.breakToken);
		if (own.node === node && own.inputBreakToken !== (input.breakToken ?? null)) {
			throw new TypeError(`${hook} must give its FragmentResult the breakToken it received`);
		}
		fragment = createFragment(own);
		breakToken = outgoingToken(box, own);
		hasInlineSize = own.hasInlineSize;
		isOwnResult = true;
	} else if (fragment === undefined) {
		throw new TypeError(`${hook} must return a FragmentResult or its options, { fragment, breakToken }, or nothing to leave the box alone`);
	} else if (fragment && fragment !== laidOut && !fragment.isMeasured) {
		throw new TypeError(`${hook} must return a FragmentResult in place of a Fragment it created`);
	}
	for (const part of [fragment, breakToken]) {
		if (part && part.node !== node) {
			throw new TypeError(`${hook} must return a fragment and break token for its node`);
		}
	}
	if (isRoot && !fragment) throw new TypeError(`${hook} must return a fragment for the root`);
	return { fragment, breakToken, hasInlineSize, isOwnResult };
}

/**
 * The token for the rest of a box. The engine adds the box's own state to the
 * tokens of its children.
 *
 * @param {OfferedBox} box
 * @param {FragmentResult} result
 * @returns {BreakToken|null}
 */
function outgoingToken({ node, breakToken: incoming }, { blockSize, childFragments, breakToken }) {
	if (!breakToken || breakToken instanceof BreakToken) return breakToken;
	const resumed = incoming?.isBreakBefore ? null : incoming;
	const token = new BlockBreakToken(node);
	token.consumedBlockSize = (resumed?.consumedBlockSize ?? 0) + blockSize;
	token.sequenceNumber = (resumed?.sequenceNumber ?? -1) + 1;
	token.childBreakTokens = breakToken.childBreakTokens ?? [];
	const last = node.children.findLast((child) => !child.isOutOfFlow);
	token.hasSeenAllChildren = !!resumed?.hasSeenAllChildren || (
		breakToken.data == null &&
		[...childFragments, ...token.childBreakTokens].some((part) => part.node === last)
	);
	token.data = breakToken.data ?? null;
	// Composition clones everything in a box that has a size and no children, with the absolute ones.
	const isClonedWhole = blockSize > 0 && token.childBreakTokens.length === 0;
	token.awaitsAbsoluteChildren = awaitsAbsoluteChildren(incoming) && childFragments.length === 0 && !isClonedWhole;
	return token;
}

/** @param {BlockBreakToken|null} breakToken - Where the box resumes */
function awaitsAbsoluteChildren(breakToken) {
	return !breakToken || breakToken.isBreakBefore || breakToken.awaitsAbsoluteChildren;
}

/**
 * Record which sizes a handler gave a fragment, so that composition writes them
 * onto the clone.
 *
 * @param {Fragment} fragment
 * @param {{ fragment: Fragment, blockSize: number, inlineSize: number }|null} laidOut -
 *   What yielding `layout()` returned and its sizes at the time, or null when it was not called.
 * @param {boolean} [hasInlineSize=false] - Whether a FragmentResult explicitly set `inlineSize`.
 * @returns {void}
 */
function recordHandlerSize(fragment, laidOut, hasInlineSize = false) {
	const { node, blockSize, inlineSize } = fragment;
	const before = fragment === laidOut?.fragment ? laidOut : null;
	if (blockSize !== before?.blockSize) fragment.isBlockSizeSet = true;
	if (hasInlineSize || (before ? inlineSize !== before.inlineSize : inlineSize !== 0 && inlineSize !== node.inlineSize)) {
		fragment.cssInlineSize = cssInlineSize(node, inlineSize);
	}
}

/**
 * Work out the margins of the children a handler measured. As in the CSS Layout
 * API, their offsets start at the border edges of the container, follow its
 * writing mode and direction, and come before relative positioning.
 *
 * @param {LayoutHandler} handler
 * @param {Fragment} fragment - The container
 * @param {BreakToken|null} breakToken - Where the container resumes
 * @returns {void}
 * @throws {TypeError} when a child has no element to place
 */
function setChildMargins(handler, { node, childFragments }, breakToken) {
	const placed = childFragments.filter((child) => child.isMeasured);
	if (placed.length === 0) return;
	const isResumed = node.boxDecorationBreak !== "clone" && breakToken?.consumedBlockSize > 0;
	const { axes, edges } = node;
	const blockEdge = isResumed ? 0 : edges.blockStart;
	for (const child of placed) {
		if (!child.node.element) {
			throw new TypeError(`${handler.constructor.name}.layoutNode() placed a child without an element`);
		}
		const blockStart = child.blockOffset - blockEdge;
		const inlineStart = child.inlineOffset - edges.inlineStart;
		child.margins = {
			[axes.blockStartSide]: blockStart,
			[axes.blockEndSide]: -blockStart - child.blockSize,
			[axes.inlineStartSide]: inlineStart,
			[axes.inlineEndSide]: -inlineStart - child.inlineSize,
		};
		child.isBlockSizeSet = true;
		child.cssInlineSize = cssInlineSize(child.node, child.inlineSize);
		child.isMeasured = false;
	}
}

/**
 * The fragments a `layoutNode()` pass asked for before it yielded `layout()`,
 * and which of them its result holds. One it does not hold is discarded, as the
 * engine does with a layout it gives up.
 */
class Measurements {
	#node;
	#children = null;
	/** @type {{ request: LayoutRequest, fragment: Fragment|null }[]} */
	#entries = [];

	/** @param {LayoutNode} node - The node the pass is for */
	constructor(node) {
		this.#node = node;
	}

	/**
	 * Have handlers see the children of the node as when the engine lays them
	 * out. The node itself has been passed to them already.
	 *
	 * @param {LayoutRequest|LayoutRequest[]} work
	 */
	scope(work) {
		for (const request of [work].flat()) {
			if (request.isIntrinsic) continue;
			if (request.node === this.#node) {
				request.handlerScope = "content";
				continue;
			}
			this.#children ??= new Set(this.#node.children);
			if (!this.#children.has(request.node)) continue;
			request.handlerScope = request.node.isInlineNode ? "content" : "node";
			request.container = this.#node;
		}
	}

	/**
	 * @param {LayoutRequest|LayoutRequest[]} work
	 * @param {Fragment|null|(Fragment|null)[]} answer
	 */
	add(work, answer) {
		const fragments = [answer].flat();
		for (const [i, request] of [work].flat().entries()) {
			if (request.container && request.node.isAbsolutelyPositioned) continue;
			if (request.handlerScope) this.#entries.push({ request, fragment: fragments[i] });
		}
	}

	/**
	 * Sort the measurements by whether a result holds them, and record the
	 * children that handlers took out of it.
	 *
	 * @param {Fragment|null} result
	 * @returns {{ repeated: LayoutRequest[], discarded: LayoutNode[] }} The nodes
	 *   to discard, and the used measurements to lay out again after that.
	 */
	settle(result) {
		const held = new Set(result?.childFragments).add(result);
		const isBuilt = result !== null && !this.#entries.some(({ fragment }) => fragment === result);
		const removed = new Set();
		const used = [];
		const discarded = new Set();
		const discard = (request) => this.#childrenIn(request).forEach((child) => discarded.add(child));
		for (const { request, fragment } of this.#entries) {
			if (fragment) {
				if (held.has(fragment)) used.push(request);
				else discard(request);
			} else if (isBuilt && !removed.has(request.node)) {
				removed.add(request.node);
				used.push(request);
				result.removedChildren.push({ node: request.node, constraintSpace: request.constraintSpace });
			} else {
				discard(request);
			}
		}
		this.#entries = [];
		// Handlers record nodes in layout order, so every used measurement after a
		// repeated one is repeated too.
		let start = used.length;
		for (let i = used.length - 1; i >= 0; i--) {
			if (!this.#childrenIn(used[i]).some((child) => discarded.has(child))) continue;
			used.slice(i, start).forEach(discard);
			start = i;
		}
		return { repeated: used.slice(start), discarded: [...discarded] };
	}

	#childrenIn({ node }) {
		return node === this.#node ? node.children : [node];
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
 * Lay out the absolutely positioned children of a container a handler laid out.
 * They take no space in it, and CSS places their clones.
 *
 * @param {Fragment} fragment - The container
 * @returns {Generator<LayoutRequest[], void, (Fragment|null)[]>}
 */
function* addAbsoluteChildren({ node, childFragments, removedChildren }) {
	const requests = [];
	for (const child of node.children) {
		if (!child.isAbsolutelyPositioned) continue;
		const request = new LayoutRequest(child, { availableInlineSize: child.inlineSize });
		request.handlerScope = "node";
		requests.push(request);
	}
	if (requests.length === 0) return;
	const fragments = yield requests;
	for (const [i, { node: child, constraintSpace }] of requests.entries()) {
		if (!fragments[i]) {
			removedChildren.push({ node: child, constraintSpace });
			continue;
		}
		fragments[i].isMeasured = false;
		// Boxes of the same z-index paint in source order (CSS2 Appendix E).
		const index = node.children.indexOf(child);
		const next = childFragments.findIndex((sibling) => node.children.indexOf(sibling.node) > index);
		childFragments.splice(next < 0 ? childFragments.length : next, 0, fragments[i]);
	}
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
 * Discard the measurements a result does not hold. A handler can only forget
 * a node altogether, so its other measurements are then laid out again.
 *
 * @param {LayoutHandler[]} handlers
 * @param {Measurements} measurements
 * @param {Fragment|null} result
 * @returns {Generator<LayoutRequest[], void, Fragment[]>}
 */
function* settle(handlers, measurements, result) {
	const { repeated, discarded } = measurements.settle(result);
	for (const node of discarded) discardLayout(handlers, node);
	const canForget = handlers.some((handler) => handler.discardLayout !== LayoutHandler.prototype.discardLayout);
	if (canForget && repeated.length > 0) yield repeated;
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
		const measurements = new Measurements(box.node);
		let result;
		try {
			let step = hook.next();
			while (!step.done) {
				const work = step.value;
				const layoutRequest = NodeInput.requestOf(input);
				const isLayout = layoutRequest !== null && work === layoutRequest;
				const isMeasurement = !isLayout && !inner;
				let answer;
				try {
					if (isLayout && inner) throw new Error("layoutNode() yielded layout() twice");
					if (layoutRequest !== null && Array.isArray(work) && work.includes(layoutRequest)) {
						throw new TypeError("layoutNode() must yield layout() on its own");
					}
					if (isLayout) yield* settle(handlers, measurements, null);
					if (!isLayout && work) {
						NodeInput.restoreSpaces(input, work);
						if (isMeasurement) measurements.scope(work);
					}
					answer = isLayout
						? (yield* runNodeHandlers(handlers, placedNodes, box, run, i + 1, work.constraintSpace)) ??
							run(box, work.constraintSpace)
						: yield work;
				} catch (error) {
					step = hook.throw(error);
					continue;
				}
				if (isMeasurement) measurements.add(work, answer);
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
			result = step.value == null
				? null
				: readNodeResult(handler, box, input, step.value, inner?.fragment ?? null);
		} catch (error) {
			if (!inner) yield* settle(handlers, measurements, null);
			throw error;
		}
		if (!inner) yield* settle(handlers, measurements, result?.fragment ?? null);
		if (result === null) {
			if (inner) {
				throw new TypeError(`${handler.constructor.name}.layoutNode() yielded layout() but returned nothing`);
			}
			continue;
		}
		const { fragment, breakToken: outgoing, hasInlineSize, isOwnResult } = result;
		if (fragment) {
			if (inner && !inner.fragment) discardLayout(handlers, box.node, i + 1);
			recordHandlerSize(fragment, size, hasInlineSize);
			const placesChildren = isOwnResult && (
				fragment.childFragments.some((child) => child.isMeasured) || fragment.removedChildren.length > 0
			);
			if (placesChildren && awaitsAbsoluteChildren(box.breakToken)) {
				yield* addAbsoluteChildren(fragment);
			}
			setChildMargins(handler, fragment, box.breakToken);
			fragment.isMeasured = false;
			fragment.breakToken = outgoing;
			return { ...inner, fragment, breakToken: outgoing };
		}
		// A handler that lays out the box around it has no way to move it.
		if (outgoing && (placedNodes.has(box.node) || box.handlerScope === "node")) {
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
