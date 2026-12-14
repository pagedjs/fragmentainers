import { ConstraintSpace } from "../fragmentation/constraint-space.js";
import { FRAGMENTATION_REGION } from "../fragmentation/constraint-space.js";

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
			fragmentationType: FRAGMENTATION_REGION,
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
 * const flow = new Fragmenter(content, { resolver });
 * for (const region of regions) {
 *     const { value, done } = flow.next();
 *     if (done) break;
 *     region.appendChild(value);
 * }
 * flow.releaseMeasurer();
 * ```
 *
 * @returns {RegionResolver} Region constraint resolver
 */
export class RegionResolver {
	/**
	 * @param {Element[]} regionElements - Ordered array of region DOM elements
	 */
	constructor(regionElements) {
		this.regions = regionElements;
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
			inlineSize: rect.width,
			blockSize: rect.height,
		};

		return new RegionConstraints({
			regionIndex,
			element,
			contentArea,
		});
	}
}
