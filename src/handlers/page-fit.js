import { LayoutHandler } from "./handler.js";
import { ConstraintSpace } from "../fragmentation/constraint-space.js";
import { FRAGMENTATION_NONE } from "../fragmentation/constraint-space.js";

const VALID_VALUES = new Set(["fill", "contain", "cover"]);

/**
 * Places page-fit elements over a full fragmentainer.
 *
 * @returns {PageFit} Page-fit layout handler
 */
class PageFit extends LayoutHandler {
	claim({ node }) {
		const value = node.getCustomProperty("page-fit");
		return value !== null && VALID_VALUES.has(value);
	}

	beforeContentLayout({ rootNode, constraintSpace, layoutChild }) {
		const placed = [];

		for (const child of rootNode.children) {
			if (!this.claim({ node: child })) continue;

			const value = child.getCustomProperty("page-fit");
			const floatSpace = new ConstraintSpace({
				availableInlineSize: constraintSpace.availableInlineSize,
				availableBlockSize: constraintSpace.fragmentainerBlockSize,
				fragmentainerBlockSize: constraintSpace.fragmentainerBlockSize,
				fragmentationType: FRAGMENTATION_NONE,
			});

			const result = layoutChild(child, floatSpace);
			placed.push({ node: child, fragment: result.fragment, fit: value });
		}

		if (placed.length === 0) return null;

		return {
			reservedBlockStart: constraintSpace.fragmentainerBlockSize,
			compose({ element: fragment }) {
				fragment.style.setProperty("position", "relative");
				for (const pf of placed) {
					const clone = pf.node.element.cloneNode(true);
					// An inline `!important` width or height would outrank the logical sizes.
					clone.style.removeProperty("width");
					clone.style.removeProperty("height");
					clone.style.setProperty("inline-size", "100%");
					clone.style.setProperty("block-size", "100%");
					clone.style.setProperty("object-fit", pf.fit);
					clone.style.setProperty("position", "absolute");
					clone.style.setProperty("inset", "0");
					fragment.appendChild(clone);
				}
			},
		};
	}
}

export { PageFit };
