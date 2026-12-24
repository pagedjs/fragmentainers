import { LayoutHandler } from "./handler.js";
import { findChildBreakToken } from "../fragmentation/tokens.js";
import { FRAGMENTATION_PAGE } from "../fragmentation/constraint-space.js";

/** Whether a table goes on below its rows, at a bottom caption or only with overflow. */
function isPastRows({ children }, breakToken) {
	if (breakToken?.isAtBlockEnd) return true;
	const lastGroup = children.findLastIndex((child) => child.display !== "table-caption");
	return children.indexOf(breakToken?.childBreakTokens[0]?.node) > lastGroup;
}

/**
 * Repeats a table header group on continued page fragments.
 */
class RepeatedTableHeader extends LayoutHandler {
	beforeChildren({ node, constraintSpace, breakToken }) {
		if (!breakToken || !node.isTable) return null;
		if (constraintSpace.fragmentationType !== FRAGMENTATION_PAGE) return null;

		const thead = node.children.find((c) => c.isTableHeaderGroup);
		if (!thead || findChildBreakToken(breakToken, thead) || isPastRows(node, breakToken)) return null;

		return {
			child: thead,
			isRepeated: true,
		};
	}
}

/**
 * Places a table footer group after the rows of every page fragment.
 */
class RepeatedTableFooter extends LayoutHandler {
	beforeChildren({ node, constraintSpace, breakToken }) {
		if (!node.isTable) return null;
		if (constraintSpace.fragmentationType !== FRAGMENTATION_PAGE) return null;

		const tfoot = node.children.find((c) => c.isTableFooterGroup);
		// CSS Tables 3 §6.2: a footer repeats up to a quarter of the page height.
		if (!tfoot || tfoot.blockSize > constraintSpace.fragmentainerBlockSize / 4) return null;
		if (isPastRows(node, breakToken)) return null;
		if (node.children.every((child) => child === tfoot || child.blockSize === 0)) return null;

		return {
			child: tfoot,
			isRepeated: breakToken?.consumedBlockSize > 0,
			isAtEnd: true,
		};
	}
}

export { RepeatedTableHeader, RepeatedTableFooter };
