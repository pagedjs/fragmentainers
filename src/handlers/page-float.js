import { LayoutHandler } from "./handler.js";
import { ConstraintSpace } from "../fragmentation/constraint-space.js";
import { FRAGMENTATION_NONE } from "../fragmentation/constraint-space.js";

/**
 * Places page floats at the fragmentainer block edges.
 *
 * @returns {PageFloat} Page-float layout handler
 */
class PageFloat extends LayoutHandler {
	claim(node) {
		return node.getCustomProperty("float-reference") === "page";
	}

	layout(rootNode, constraintSpace, breakToken, layoutChild) {
		let reservedBlockStart = 0;
		let reservedBlockEnd = 0;
		const placed = [];

		for (const child of rootNode.children) {
			if (!this.claim(child)) continue;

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

		return {
			reservedBlockStart,
			reservedBlockEnd,
			afterRender(fragment) {
				if (placed.length === 0) return;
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
