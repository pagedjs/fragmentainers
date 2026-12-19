import { LayoutHandler } from "./handler.js";
import { ConstraintSpace } from "../fragmentation/constraint-space.js";
import { FRAGMENTATION_NONE } from "../fragmentation/constraint-space.js";
import { HORIZONTAL_AXES } from "../layout/flow-axes.js";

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
 * Places page floats at the fragmentainer block edges.
 *
 * @returns {PageFloat} Page-float layout handler
 */
class PageFloat extends LayoutHandler {
	// Top-level floats placed on the fragmentainer being laid out.
	/** @type {Set<import("../layout/layout-node-base.js").LayoutNode>} */
	#selected = new Set();

	claim({ node }) {
		return this.#selected.has(node);
	}

	beforeContentLayout({ rootNode, constraintSpace, layoutChild }) {
		let reservedBlockStart = 0;
		let reservedBlockEnd = 0;
		const placed = [];
		this.#selected = new Set();
		const axes = this.context?.axes ?? HORIZONTAL_AXES;

		for (const child of rootNode.children) {
			if (child.getCustomProperty("float-reference") !== "page") continue;
			this.#selected.add(child);

			const floatSpace = new ConstraintSpace({
				availableInlineSize: constraintSpace.availableInlineSize,
				availableBlockSize: constraintSpace.fragmentainerBlockSize,
				fragmentainerBlockSize: constraintSpace.fragmentainerBlockSize,
				fragmentationType: FRAGMENTATION_NONE,
			});

			const result = layoutChild(child, floatSpace);
			const placement = floatPlacement(child.getCustomProperty("float"), axes);

			placed.push({ node: child, placement });

			if (placement === PLACEMENT_BLOCK_START) {
				reservedBlockStart += result.fragment.blockSize;
			} else {
				reservedBlockEnd += result.fragment.blockSize;
			}
		}

		if (placed.length === 0) return null;

		return {
			reservedBlockStart,
			reservedBlockEnd,
			compose({ element: fragment }) {
				fragment.style.setProperty("position", "relative");
				for (const { node, placement } of placed) {
					// Page floats are unfragmented. Fragment.build() would omit the float's own box.
					const floatContent = node.element.cloneNode(true);
					node.context.cloneMap.trackDeep(floatContent, node.element);
					const floatWrapper = document.createElement("div");
					floatWrapper.style.setProperty("position", "absolute");
					floatWrapper.style.setProperty("inset-inline-start", "0");
					floatWrapper.style.setProperty("inset-inline-end", "0");
					if (placement === PLACEMENT_BLOCK_START) {
						floatWrapper.style.setProperty("inset-block-start", "0");
					} else {
						floatWrapper.style.setProperty("inset-block-end", "0");
					}
					floatWrapper.appendChild(floatContent);
					fragment.appendChild(floatWrapper);
				}
			},
		};
	}
}

export { PageFloat };
