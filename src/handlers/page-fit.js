import { LayoutHandler } from "./handler.js";
import { ConstraintSpace, FRAGMENTATION_NONE } from "../fragmentation/constraint-space.js";

const VALID_VALUES = new Set(["fill", "contain", "cover"]);

/**
 * How a box asks to fill a page.
 *
 * @param {import("../layout/layout-node-base.js").LayoutNode} node
 * @returns {string|null} The `--page-fit` value, or null when it names none
 */
function pageFitValue(node) {
	const value = node.getCustomProperty("page-fit");
	return VALID_VALUES.has(value) ? value : null;
}

/**
 * Places page-fit elements over a full fragmentainer.
 */
class PageFit extends LayoutHandler {
	claimChild({ child }) {
		return pageFitValue(child) !== null;
	}

	beforeFragmentLayout({ node, constraintSpace, breakToken, layoutChild }) {
		if (breakToken?.isComplete) return null;
		const placed = [];

		for (const child of node.children) {
			const fit = pageFitValue(child);
			if (fit === null) continue;

			const floatSpace = new ConstraintSpace({
				availableInlineSize: constraintSpace.availableInlineSize,
				availableBlockSize: constraintSpace.fragmentainerBlockSize,
				fragmentainerBlockSize: constraintSpace.fragmentainerBlockSize,
				fragmentationType: FRAGMENTATION_NONE,
			});

			const { fragment } = layoutChild(child, floatSpace);
			placed.push({ child, fragment, fit });
		}

		if (placed.length === 0) return null;

		return {
			reserved: { blockStart: constraintSpace.fragmentainerBlockSize },
			data: placed,
		};
	}

	composeFragment({ element: fragment, data: placed }) {
		if (!placed || placed.length === 0) return;
		fragment.style.setProperty("position", "relative");
		for (const pf of placed) {
			const clone = pf.child.element.cloneNode(true);
			clone.style.removeProperty("width");
			clone.style.removeProperty("height");
			clone.style.setProperty("inline-size", "100%");
			clone.style.setProperty("block-size", "100%");
			clone.style.setProperty("object-fit", pf.fit);
			clone.style.setProperty("position", "absolute");
			clone.style.setProperty("inset", "0");
			fragment.appendChild(clone);
		}
	}
}

export { PageFit };
