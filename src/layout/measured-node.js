import { LayoutNode } from "./layout-node-base.js";
import { DOMLayoutNode } from "./layout-node.js";
import { placeCells } from "./table-grid.js";

const STRUCTURE = ["element", "debugName", "children", "isMounted", "cells", "joiningCells"];
/** They refer to other boxes, or to live style. */
const UNSENT = ["cumulativeHeights", "styleMap"];
const INLINE_VALUES = [
	"isInlineNode", "isInlineFormattingContext", "whiteSpace", "lineHeight", "contentBoxExtent", "orphans", "widows",
];
const BOX_VALUES = Object.entries(Object.getOwnPropertyDescriptors(DOMLayoutNode.prototype))
	.filter(([name, { get }]) => get && !STRUCTURE.includes(name) && !UNSENT.includes(name))
	.map(([name]) => name);

/**
 * Read all that layout can ask of a box, to send to another document. Values
 * that are the default of `LayoutNode` are left out.
 *
 * @param {LayoutNode} node
 * @returns {object} By property name
 */
export function readValues(node) {
	const values = {};
	for (const name of node.isInlineNode ? INLINE_VALUES : BOX_VALUES) {
		if (
			(name === "tableData" && !node.isTable) || (name === "gridRows" && !node.isGridContainer) ||
			(name === "flowBlockStart" && !node.isFloating)
		) continue;
		const value = node[name];
		if (value !== (Reflect.get(LayoutNode.prototype, name, node) ?? false)) values[name] = value;
	}
	return values;
}

/** A box with the values that were read of it in another document. */
export class MeasuredNode extends LayoutNode {
	element = null;
	/** The nodes an anonymous box holds. */
	childNodes = [];
	inlineItemsData = null;
	#values;
	#isMeasured = false;
	/** @type {MeasuredNode[]} */
	#children = [];
	/** @type {MeasuredNode|null} */
	#parent = null;
	/** @type {ReturnType<typeof placeCells>|null} */
	#placedCells = null;
	#isOneColumn = false;

	/**
	 * @param {import("../fragmentation/flow-context.js").FlowContext} context
	 * @param {Element|null} element
	 * @param {object} [values] - Those known before it is measured, by property name
	 */
	constructor(context, element, values = {}) {
		super();
		this.context = context;
		this.element = element;
		this.#values = values;
	}

	/** @param {object} values - What was read of the box */
	setMeasured(values) {
		this.#values = values;
		this.#isMeasured = true;
	}

	/** @returns {*} Throws for a value that layout cannot have yet, instead of giving it the default. */
	read(name) {
		if (name in this.#values) return this.#values[name];
		if (!this.#isMeasured || (UNSENT.includes(name) && !this.#values.isInlineNode)) {
			throw new Error(`The frame did not measure ${name} of ${this.element?.localName ?? "the root"}`);
		}
		return Reflect.get(LayoutNode.prototype, name, this);
	}

	get isMounted() {
		return this.#isMeasured;
	}

	get children() {
		return this.#children;
	}

	set children(children) {
		this.#children = children;
		this.#placedCells = null;
		for (const child of children) child.#parent = this;
	}

	get cells() {
		return this.isTableRow ? this.children : [];
	}

	get #cellPlacement() {
		this.#placedCells ??= placeCells(this.children.filter((child) => child.isTableRow));
		return this.#placedCells;
	}

	spanningCells(row) {
		return this.#cellPlacement.spanningCells.get(row) ?? [];
	}

	get joiningCells() {
		const group = this.#parent;
		if (!group?.isTable && !group?.isTableSection) return new Set();
		return group.#cellPlacement.joiningCells.get(this) ?? new Set();
	}

	get contentRect() {
		return this.#values.contentRect;
	}

	measureLines() {
		return this.#values.lines;
	}

	staticInlineEdges() {
		return this.read("staticInlineEdges");
	}

	/** The content was measured in one column. Only the block size was measured before that too. */
	measureAsOneColumn() {
		this.#isOneColumn = true;
	}

	get #holdsOneColumn() {
		return this.#isOneColumn || this.children.some(child => child.#holdsOneColumn);
	}

	/** As in `DOMLayoutNode`, a box has its columns side by side until they are laid out. */
	get blockSize() {
		const { multicolBlockSize } = this.#values;
		return multicolBlockSize === undefined || this.#holdsOneColumn ? this.read("blockSize") : multicolBlockSize;
	}

	/** The frame has measured the spanners at this size. */
	measureSpanners() {}

	computedBlockSize() {
		return this.#values.computedBlockSize ?? null;
	}

	borderBoxBlockSize() {
		return this.#values.borderBoxBlockSize ?? null;
	}

	blockSizeLimits() {
		return this.#values.blockSizeLimits ?? super.blockSizeLimits();
	}
}

for (const name of new Set([...BOX_VALUES, ...INLINE_VALUES, ...UNSENT])) {
	if (name === "blockSize") continue;
	Object.defineProperty(MeasuredNode.prototype, name, {
		get() {
			return this.read(name);
		},
	});
}
