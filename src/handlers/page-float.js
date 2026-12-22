import { LayoutHandler } from "./handler.js";
import { ConstraintSpace, FRAGMENTATION_NONE } from "../fragmentation/constraint-space.js";
import { HORIZONTAL_AXES } from "../layout/flow-axes.js";
import { collapseMargins, collectThroughMargins, MarginStrut } from "../layout/margin-collapsing.js";

/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

const PLACEMENT_BLOCK_START = "block-start";
const PLACEMENT_BLOCK_END = "block-end";

/**
 * The fragmentainer edge a page float is placed at. `top`/`bottom` are
 * physical sides, so they name a block edge only through the flow's axes;
 * any other value places it at block-start.
 *
 * @param {string|null} value - The `--float` value
 * @param {import("../layout/flow-axes.js").FlowAxes} axes - The flow's axes
 * @returns {string} PLACEMENT_BLOCK_START | PLACEMENT_BLOCK_END
 */
function floatPlacement(value, axes) {
	return value === PLACEMENT_BLOCK_END || value === axes.blockEndSide
		? PLACEMENT_BLOCK_END
		: PLACEMENT_BLOCK_START;
}

/**
 * Whether the element is a page float layout can place. The next measurement
 * segment's first child is among the root's children as a detached lookahead.
 * It has no geometry, and must stay in flow to force the break before it.
 *
 * @param {LayoutNode} node
 * @returns {boolean}
 */
function isPageFloat(node) {
	return node.element?.isConnected !== false && node.getCustomProperty("float-reference") === "page";
}

/**
 * Block size of a float's margin box. Its wrapper is absolutely positioned and
 * so a formatting context root, which keeps the float's margins inside. The
 * margins of its first and last children collapse with its own (CSS2 §8.3.1).
 *
 * @param {LayoutNode} node
 * @param {Fragment} fragment
 * @returns {number} CSS pixels
 */
function marginBoxBlockSize(node, fragment) {
	const strut = new MarginStrut();
	for (const margin of collectThroughMargins(node)) strut.append(margin);
	const throughStart = strut.resolve();
	strut.append(node.marginBlockStart || 0);
	const throughEnd = node.collapsedMarginBlockEnd || 0;
	const end = collapseMargins(node.marginBlockEnd || 0, throughEnd) - throughEnd;
	// An auto-sized fragment already includes its children's margins.
	const included = fragment.hasFixedBlockSize ? 0 : throughStart;
	return Math.max(0, fragment.blockSize + strut.resolve() - included + end);
}

/**
 * @typedef {object} MeasuredFloat
 * @property {LayoutNode} child
 * @property {string} placement - PLACEMENT_BLOCK_START | PLACEMENT_BLOCK_END
 * @property {number} blockSize - Margin-box block size in CSS pixels
 */

/**
 * Places each page float at a block edge of the page its source position falls
 * on. A float that does not fit there waits for the next page, along with every
 * later one, and the content after it fills the page.
 *
 * css-page-floats-3 §8 places floats in document order and §8.2 stacks each one
 * clear of the last one at the same edge: block-start floats downwards, and
 * block-end floats upwards from the edge.
 */
class PageFloat extends LayoutHandler {
	/** @type {Set<LayoutNode>} The top-level floats of the current segment. */
	#floats = new Set();
	#page = newPage();
	#queuedReserved = { blockStart: 0, blockEnd: 0 };

	claimChild({ child }) {
		return this.#floats.has(child);
	}

	beforeFragmentLayout({ node, constraintSpace, breakToken, breakData: queue = [], layoutChild }) {
		this.#floats = new Set(breakToken?.isComplete ? [] : node.children.filter(isPageFloat));
		const page = newPage();
		this.#page = page;
		let room = constraintSpace.availableBlockSize;
		for (const queued of queue) {
			// A float left behind by an earlier segment can no longer be measured.
			const float = queued.child.element.isConnected
				? this.#measure(queued.child, constraintSpace, layoutChild)
				: queued;
			// The first one is placed even when it is taller than the page, which
			// then holds nothing else.
			if (page.queue.length > 0 || (page.queued.length > 0 && float.blockSize > room)) {
				page.queue.push(float);
			} else {
				page.queued.push(float);
				room -= float.blockSize;
			}
		}
		page.isFull = page.queue.length > 0;
		const result = this.#result(constraintSpace);
		this.#queuedReserved = result.reserved;
		return result;
	}

	afterFragmentLayout({ fragment, claims, constraintSpace, layoutChild }) {
		if (claims.length === 0 && this.#page.fits.size === 0) return null;
		this.#decide(fragment, claims, constraintSpace, layoutChild);
		const result = this.#result(constraintSpace);
		// The engine adds this to what beforeFragmentLayout() reserved.
		result.reserved.blockStart -= this.#queuedReserved.blockStart;
		result.reserved.blockEnd -= this.#queuedReserved.blockEnd;
		return result;
	}

	/**
	 * Sort the floats an attempt reached into those that fit and those that wait.
	 * Reserving space can move a float's source position to the next page. Such a
	 * float gives its space back and does not fit again on this page, so the
	 * attempts settle.
	 *
	 * @param {Fragment} fragment - The attempt's main-flow fragment
	 * @param {import("./handler.js").ChildClaim[]} claims
	 * @param {ConstraintSpace} constraintSpace
	 * @param {import("./handler.js").LayoutChildFunction} layoutChild
	 * @returns {void}
	 */
	#decide(fragment, claims, constraintSpace, layoutChild) {
		const page = this.#page;
		const claimed = new Set(claims.map(({ child }) => child));
		for (const child of page.fits.keys()) {
			if (claimed.has(child)) continue;
			page.fits.delete(child);
			page.isFull = true;
		}

		const { reserved } = this.#result(constraintSpace);
		let room = constraintSpace.availableBlockSize - reserved.blockStart - reserved.blockEnd;
		let added = 0;
		page.waiting = [];
		for (const { child, constraintSpace: space } of claims) {
			if (page.fits.has(child)) continue;
			const float = this.#measure(child, constraintSpace, layoutChild);
			// The space at the source position excludes the float's own margin,
			// which its margin box counts too.
			const ahead = space.availableBlockSize + Math.max(0, child.marginBlockStart || 0) - added;
			const isAlone = fragment.blockSize === 0 && page.queued.length + page.fits.size === 0;
			if (!page.isFull && (float.blockSize <= Math.min(ahead, room) || (isAlone && room > 0))) {
				page.fits.set(child, float);
				added += float.blockSize;
				room -= float.blockSize;
			} else {
				page.waiting.push(float);
				page.isFull = true;
			}
		}
	}

	/** The hook result for the floats placed on this page and those that wait. */
	#result(constraintSpace) {
		const { queued, fits, queue, waiting } = this.#page;
		const reserved = { blockStart: 0, blockEnd: 0 };
		const offsets = { blockStart: 0, blockEnd: 0 };
		const placed = [...queued, ...fits.values()].map(({ child, placement, blockSize }) => {
			const edge = placement === PLACEMENT_BLOCK_START ? "blockStart" : "blockEnd";
			const offset = offsets[edge];
			offsets[edge] += blockSize;
			const room = constraintSpace.availableBlockSize - reserved.blockStart - reserved.blockEnd;
			reserved[edge] += Math.max(0, Math.min(blockSize, room));
			return { child, placement, offset };
		});
		const next = [...queue, ...waiting];
		return {
			reserved,
			data: placed.length > 0 ? placed : undefined,
			breakData: next.length > 0 ? next : undefined,
			hasPending: next.length > 0,
		};
	}

	/** @returns {MeasuredFloat} */
	#measure(child, constraintSpace, layoutChild) {
		const known = this.#page.measured.get(child);
		if (known) return known;
		const floatSpace = new ConstraintSpace({
			availableInlineSize: constraintSpace.availableInlineSize,
			availableBlockSize: constraintSpace.fragmentainerBlockSize,
			fragmentainerBlockSize: constraintSpace.fragmentainerBlockSize,
			fragmentationType: FRAGMENTATION_NONE,
		});
		const float = {
			child,
			placement: floatPlacement(child.getCustomProperty("float"), this.context?.axes ?? HORIZONTAL_AXES),
			blockSize: marginBoxBlockSize(child, layoutChild(child, floatSpace).fragment),
		};
		this.#page.measured.set(child, float);
		return float;
	}

	composeFragment({ element, data: placed }) {
		if (!placed) return;
		element.style.setProperty("position", "relative");
		for (const { child, placement, offset } of placed) {
			// Page floats are unfragmented. Fragment.build() would omit the float's own box.
			const floatContent = child.element.cloneNode(true);
			child.context.cloneMap.trackDeep(floatContent, child.element);
			const floatWrapper = document.createElement("div");
			floatWrapper.style.setProperty("position", "absolute");
			floatWrapper.style.setProperty("inset-inline-start", "0");
			floatWrapper.style.setProperty("inset-inline-end", "0");
			floatWrapper.style.setProperty(`inset-${placement}`, `${offset}px`);
			floatWrapper.appendChild(floatContent);
			element.appendChild(floatWrapper);
		}
	}
}

/**
 * What the attempts at one page have decided.
 *
 * @returns {{
 *   measured: Map<LayoutNode, MeasuredFloat>,
 *   queued: MeasuredFloat[],
 *   fits: Map<LayoutNode, MeasuredFloat>,
 *   queue: MeasuredFloat[],
 *   waiting: MeasuredFloat[],
 *   isFull: boolean,
 * }} `queued` holds the floats from earlier pages placed here and `fits` the
 *   page's own. `queue` holds the ones from earlier pages that still wait and
 *   `waiting` the page's own. `isFull` is set once a float has to wait.
 */
function newPage() {
	return { measured: new Map(), queued: [], fits: new Map(), queue: [], waiting: [], isFull: false };
}

export { PageFloat };
