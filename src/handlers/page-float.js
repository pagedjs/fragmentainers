import { LayoutHandler } from "./handler.js";
import { ConstraintSpace } from "../fragmentation/constraint-space.js";
import { FRAGMENTATION_NONE } from "../fragmentation/constraint-space.js";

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
			const placement = child.getCustomProperty("float") === "bottom" ? "bottom" : "top";

			placed.push({ node: child, placement });

			if (placement === "top") {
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
					floatWrapper.style.setProperty("left", "0");
					floatWrapper.style.setProperty("right", "0");
					if (placement === "top") {
						floatWrapper.style.setProperty("top", "0");
					} else {
						floatWrapper.style.setProperty("bottom", "0");
					}
					floatWrapper.appendChild(floatContent);
					fragment.appendChild(floatWrapper);
				}
			},
		};
	}
}

export { PageFloat };
