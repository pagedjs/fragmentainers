/** @import { LayoutNode } from "./layout-node-base.js" */

/**
 * @typedef {object} SpanningCell
 * @property {LayoutNode} node
 * @property {LayoutNode} row - The row the cell belongs to.
 * @property {LayoutNode|null} before - The row's own cell it precedes; null when it follows them all.
 * @property {number} rowSpan - Rows left from this one on, as the `rowspan` attribute counts them: 0 spans to the end of the row group.
 */

/**
 * Assign the cells of a row group to columns (HTML §4.9.12.1).
 *
 * @param {LayoutNode[]} rows - All rows of the group
 * @returns {{ columnCells: LayoutNode[], spanningCells: Map<LayoutNode, SpanningCell[]>, joiningCells: Map<LayoutNode, Set<LayoutNode>> }}
 *   For each column, a cell that spans no other, or a hole when there is none;
 *   for each row, the cells spanning in from the rows before it; and for each
 *   row, those cells and its own that reach a later row.
 */
export function placeCells(rows) {
	const columnCells = [];
	const spanningCells = new Map();
	const joiningCells = new Map();
	const join = (row, cell) => {
		if (!joiningCells.has(row)) joiningCells.set(row, new Set());
		joiningCells.get(row).add(cell);
	};
	const open = [];
	rows.forEach((row, rowIndex) => {
		const spanning = [];
		let column = 0;
		const isOpen = () => open[column]?.endRow > rowIndex;
		const addSpanning = (before) => {
			const { cell, row, endRow } = open[column];
			if (spanning.at(-1)?.node !== cell) {
				const rowSpan = Number.isFinite(endRow) ? endRow - rowIndex : 0;
				spanning.push({ node: cell, row, before, rowSpan });
			}
		};
		for (const cell of row.cells) {
			for (; isOpen(); column++) addSpanning(cell);
			const { colSpan = 1, rowSpan = 1 } = cell.element ?? {};
			if (colSpan === 1) columnCells[column] ??= cell;
			for (const end = column + colSpan; column < end; column++) {
				if (rowSpan !== 1) open[column] = { cell, row, endRow: rowIndex + (rowSpan || Infinity) };
			}
		}
		columnCells.length = Math.max(columnCells.length, column);
		for (; column < open.length; column++) {
			if (isOpen()) addSpanning(null);
		}
		if (spanning.length > 0) spanningCells.set(row, spanning);
		for (const { node, row: firstRow } of spanning) {
			join(firstRow, node);
			join(row, node);
		}
	});
	return { columnCells, spanningCells, joiningCells };
}
