/**
 * Multicol processor — replaces CSS column layout with
 * the library's fragmentation engine output.
 */
import { Fragmenter } from "../../src/index.js";
import { transfer } from "./transfer.js";
import { ContentParser } from "../../debug/content-parser.js";
import "../../src/components/fragment-container.js";
import "./multicol-container.js";

/**
 * Find all elements in the subtree that use CSS columns.
 */
export function findMulticolContainers(root) {
	const result = [];
	for (const el of root.querySelectorAll("*")) {
		const style = getComputedStyle(el);
		if (
			(style.columnCount !== "auto" && parseInt(style.columnCount) > 0) ||
			(style.columnWidth !== "auto" && style.columnWidth !== "none")
		) {
			result.push(el);
		}
	}
	return result;
}

/**
 * Replace a single multicol container's content with fragmented columns,
 * laid out by a fixed-size column flow.
 *
 * @param {HTMLElement} container - Element with CSS columns; its children
 *   move into the flow and its column styles are reset.
 * @returns {Promise<void>} Resolves once the columns are appended.
 */
export async function multicol(container) {
	const style = getComputedStyle(container);
	// The flow's writing mode is the principal one, read off the body.
	const vertical = getComputedStyle(document.body).writingMode !== "horizontal-tb";

	const totalInlineSize = vertical ? container.clientHeight : container.clientWidth;
	const totalBlockSize = vertical ? container.clientWidth : container.clientHeight;
	const columnCount = parseInt(style.columnCount) || 1;
	const columnGap = style.columnGap === "normal" ? 0 : parseFloat(style.columnGap) || 0;

	const columnInlineSize = (totalInlineSize - (columnCount - 1) * columnGap) / columnCount;

	if (columnInlineSize <= 0 || totalBlockSize <= 0) return;

	const content = document.createDocumentFragment();
	while (container.firstChild) {
		content.appendChild(container.firstChild);
	}

	container.style.columns = "auto";
	container.style.columnCount = "auto";
	container.style.columnWidth = "auto";
	container.style.columnFill = "initial";
	container.style.columnGap = "0";

	const styles = ContentParser.collectDocumentStyles();
	const flow = new Fragmenter(content, {
		inlineSize: columnInlineSize,
		blockSize: totalBlockSize,
		styles,
	});
	await flow.preload();

	const mc = document.createElement("multicol-container");
	mc.setColumns(columnInlineSize, totalBlockSize, columnGap);
	const columns = document.documentElement.hasAttribute("data-spec-transfer") ? transfer(flow, styles) : flow;
	for (const fragmentainer of columns) {
		const colEl = document.createElement("div");
		colEl.appendChild(fragmentainer);
		mc.appendChild(colEl);
	}

	container.appendChild(mc);
}
