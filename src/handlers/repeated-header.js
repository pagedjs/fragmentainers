import { LayoutHandler } from "./handler.js";
import { findChildBreakToken } from "../fragmentation/tokens.js";
import { FRAGMENTATION_PAGE } from "../fragmentation/constraint-space.js";

/**
 * Repeats a table header group on continued page fragments.
 */
class RepeatedTableHeader extends LayoutHandler {
	beforeChildren({ node, constraintSpace, breakToken }) {
		if (!breakToken || !node.isTable) return null;
		if (constraintSpace.fragmentationType !== FRAGMENTATION_PAGE) return null;

		const thead = node.children.find((c) => c.isTableHeaderGroup);
		if (!thead || findChildBreakToken(breakToken, thead)) return null;

		return {
			child: thead,
			isRepeated: true,
		};
	}
}

export { RepeatedTableHeader };
