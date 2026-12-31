import { ConstraintSpace } from "../fragmentation/constraint-space.js";
import { FRAGMENTATION_REGION } from "../fragmentation/constraint-space.js";
import { HORIZONTAL_AXES } from "../layout/flow-axes.js";

/** @import { FlowAxes } from "../layout/flow-axes.js" */

/**
 * Resolved region dimensions for one region element.
 *
 * @returns {RegionConstraints} Resolved region constraint record
 */
export class RegionConstraints {
	/**
	 * @param {object} opts
	 * @param {number} opts.regionIndex
	 * @param {Element} opts.element - The target region DOM element
	 * @param {{ inlineSize: number, blockSize: number }} opts.contentArea
	 */
	constructor({ regionIndex, element, contentArea }) {
		this.regionIndex = regionIndex;
		this.element = element;
		this.contentArea = contentArea;
	}

	/** Build a ConstraintSpace for layout from these region dimensions. */
	toConstraintSpace() {
		return new ConstraintSpace({
			availableInlineSize: this.contentArea.inlineSize,
			availableBlockSize: this.contentArea.blockSize,
			fragmentainerBlockSize: this.contentArea.blockSize,
			blockOffsetInFragmentainer: 0,
			blockFragmentationType: FRAGMENTATION_REGION,
		});
	}
}

/**
 * Resolver that reads fragmentainer dimensions from a chain of DOM region elements.
 *
 * Each region's `getBoundingClientRect()` supplies the fragmentainer size.
 * Request at most one fragment per region.
 *
 * ```js
 * const resolver = new RegionResolver(regions);
 * const fragmenter = new Fragmenter(content, { resolver });
 * for (const region of regions) {
 *     const { value, done } = fragmenter.next();
 *     if (done) break;
 *     region.appendChild(value);
 * }
 * fragmenter.releaseMeasurer();
 * ```
 *
 * @returns {RegionResolver} Region constraint resolver
 */
export class RegionResolver {
	/**
	 * @param {Element[]} regionElements - Ordered array of region DOM elements
	 * @param {object} [options]
	 * @param {FlowAxes} [options.axes] - Axes of the flow poured into the
	 *   regions; maps each region's rect onto inline and block sizes. A
	 *   Fragmenter replaces it with its principal axes before resolving.
	 */
	constructor(regionElements, { axes = HORIZONTAL_AXES } = {}) {
		this.regions = regionElements;
		/** @type {FlowAxes} */
		this.axes = axes;
	}

	/**
	 * Resolve the constraint space for a specific region.
	 *
	 * @param {number} regionIndex - Zero-based region index
	 * @returns {RegionConstraints}
	 */
	resolve(regionIndex) {
		const element = this.regions[regionIndex];
		const rect = element.getBoundingClientRect();
		const contentArea = {
			inlineSize: this.axes.inlineSize(rect),
			blockSize: this.axes.blockSize(rect),
		};

		return new RegionConstraints({
			regionIndex,
			element,
			contentArea,
		});
	}
}
