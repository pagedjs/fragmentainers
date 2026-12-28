import { FlowContext } from "../fragmentation/flow-context.js";
import { flowAxes } from "../layout/flow-axes.js";
import { isMonolithic } from "../layout/layout-helpers.js";
import { DOMLayoutNode } from "../layout/layout-node.js";
import { readValues } from "../layout/measured-node.js";
import { StyleCache } from "../styles/style-cache.js";
import { isPseudoElement, PseudoElements } from "./passes/pseudo-elements.js";
import { walkSheets } from "../styles/walk-rules.js";
import { removeTypedAttribute, setTypedAttribute } from "../styles/typed-attr.js";
import { measureFrameOffsets } from "./line-box.js";
import "../components/content-measure.js";

const DEFAULT_LINE_HEIGHT = 16;
const HTML_NS = "http://www.w3.org/1999/xhtml";

/**
 * Where the pages of a segment are expected to end, without breaking it.
 *
 * @typedef {object} PageEnds
 * @property {number} origin - Viewport block offset the first page starts at
 * @property {number} first - Block size of the first page
 * @property {number} next - Block size of the pages after it
 * @property {number} count - How many pages are laid out from this measurement
 */

/**
 * Whether a page can end at this line. Space left at a page end puts it before
 * the expected one, and margins truncated at a break (CSS Fragmentation §5.2)
 * put it after, both adding up over the pages.
 */
function isNearPageEnd(lineStart, lineHeight, { origin, first, next, count }) {
	let end = origin + first;
	for (let page = 1; page <= count; page++, end += next) {
		if (lineStart > end + (1 + page) * lineHeight) continue;
		return lineStart >= end - (3 + 2 * page) * lineHeight;
	}
	return false;
}

function readInline(node, ids, pages) {
	const lines = node.measureLines();
	const { lineHeight, orphans, widows, inlineItemsData } = node;
	const { count, blockStarts } = lines;
	const offsets = measureFrameOffsets(node.measurer, node.measuredItems, lines.boundaries, line => !pages ||
		// CSS Fragmentation §4.4 Rule 3. Layout keeps the orphans when there are
		// too few lines for both, and weighs a break before that many lines
		// against earlier ones.
		((line <= orphans || count - line >= widows) &&
			isNearPageEnd(blockStarts[line], lineHeight || DEFAULT_LINE_HEIGHT, pages)));
	return {
		values: { ...readValues(node), lines: { ...lines, offsets }, contentRect: count ? null : node.contentRect.toJSON() },
		childNodes: node.childNodes.map(child => ids.get(child)),
		textContent: inlineItemsData.textContent,
		items: inlineItemsData.items.map(({ element, domNode, ...item }) => ({
			...item, element: ids.get(element), domNode: ids.get(domNode),
		})),
	};
}

/**
 * Put the content of each multicol container in one column, which layout
 * divides. Containers are done by how deep they nest, as layout reaches them.
 *
 * @returns {Map<DOMLayoutNode, number>} The block size of each multicol
 *   container, and of the boxes around it, with its columns side by side
 */
function mergeColumns(root) {
	const blockSizes = new Map();
	let containers, holders;
	const findContainers = (node) => {
		if (node.isMulticolContainer) containers.push(node);
		else if (isMonolithic(node) || !node.children.map(findContainers).includes(true)) return false;
		else if (node.isFlexContainer || node.isGridContainer || node.isTable) {
			// Layout reads the tracks and items around the columns before it merges them.
			throw new Error("Frame measurement does not support columns inside flex boxes, grids or tables yet");
		}
		holders.push(node);
		return true;
	};
	for (let boxes = [root]; boxes.length; boxes = containers.flatMap(node => node.children)) {
		containers = [];
		holders = [];
		boxes.forEach(findContainers);
		for (const node of holders) blockSizes.set(node, node.blockSize);
		for (const node of containers) node.measureAsOneColumn();
		for (const node of containers) {
			const { inlineStart, inlineEnd } = node.edges;
			node.measureSpanners(node.inlineSize - inlineStart - inlineEnd);
		}
	}
	return blockSizes;
}

function readBox(node, ids, pages, blockSizes, container = null, root = node) {
	if (node.isInlineNode) return readInline(node, ids, pages);
	// Columns end at heights that layout tries out.
	const isBalanced = node.isMulticolContainer;
	return {
		element: ids.get(node.element),
		values: {
			...readValues(node), multicolBlockSize: blockSizes.get(node),
			computedBlockSize: node.computedBlockSize(),
			borderBoxBlockSize: node.borderBoxBlockSize(), blockSizeLimits: node.blockSizeLimits(),
			...(node.position === "fixed" && { staticInlineEdges: node.staticInlineEdges(container, root) }),
		},
		children: node.children.map(child => readBox(child, ids, isBalanced ? null : pages, blockSizes, node, root)),
	};
}

/** @returns {object|null} What an element counts, or null for one that has no part in it. */
function readCounterStyle(element) {
	const { display, counterReset, counterSet, counterIncrement } = getComputedStyle(element);
	const content = isPseudoElement(element) ? getComputedStyle(element, `::${element.dataset.pseudo}`).content : "none";
	const isDefault = [counterReset, counterSet, counterIncrement, content].every(value => value === "none") &&
		display !== "none" && display !== "contents";
	return isDefault ? null : { display, counterReset, counterSet, counterIncrement, content };
}

function setAttributes(element, attributes) {
	for (const [name, value, namespace = null] of attributes) element.setAttributeNS(namespace, name, value);
}

/**
 * Read the author's margins of elements about to be given others, which each
 * node then keeps.
 */
function readMargins(node, elements) {
	if (elements.has(node.element)) void node.marginBlockStart;
	for (const child of node.children) readMargins(child, elements);
}

/** @type {Map<string, CSSStyleSheet>} */
const SHADOW_SHEETS = new Map();

function shadowSheet(css) {
	if (!SHADOW_SHEETS.has(css)) {
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(css);
		SHADOW_SHEETS.set(css, sheet);
	}
	return SHADOW_SHEETS.get(css);
}

function createElement({ namespace = HTML_NS, tag, isDefined, attributes }) {
	// For `:defined` to match.
	if (isDefined && !customElements.get(tag)) customElements.define(tag, class extends HTMLElement {});
	const element = document.createElementNS(namespace, tag);
	setAttributes(element, attributes);
	return element;
}

/** Create the content, and number its nodes as the parent does. */
function createContent(nodes) {
	const content = document.createDocumentFragment();
	const ids = new Map();
	const copies = [];
	for (const entry of nodes) {
		let copy;
		if (entry.shadowSheets) {
			copy = copies[entry.parent].attachShadow({ mode: "open" });
			copy.adoptedStyleSheets = entry.shadowSheets.map(shadowSheet);
		} else {
			copy = entry.tag ? createElement(entry) : document.createTextNode(entry.text);
			(copies[entry.parent] ?? content).append(copy);
		}
		ids.set(copy, copies.push(copy) - 1);
	}
	return { content, copies, ids };
}

function nextTask() {
	return new Promise(resolve => {
		const { port1, port2 } = new window.MessageChannel();
		port1.onmessage = () => {
			port1.close();
			resolve();
		};
		port2.postMessage(null);
	});
}

/**
 * Lay out the content of each request at its width, and reply with its boxes.
 * Requests are independent of each other, and answered in order.
 *
 * An override is the index of a node, or null for the root, with the name and
 * value of an attribute that the measurement sheet reads.
 *
 * Only lines near an expected page end get offsets, unless a request asks for
 * all of them.
 *
 * @param {{ css: string, htmlAttributes: string[][], bodyAttributes: string[][], writingMode: string, direction: string }} input -
 *   The last two are of the principal writing mode
 * @param {MessagePort} port - Receives `{ nodes, overrides, width, isContinued, blockSizes, pageCount, allOffsets }`
 * @returns {Promise<void>}
 */
export async function readFrame({ css, htmlAttributes, bodyAttributes, writingMode, direction }, port) {
	// Chromium gives the document of a new cross-process frame no boxes until
	// the parent process reports that the frame is displayed.
	while (!document.documentElement.getClientRects().length) await nextTask();
	setAttributes(document.documentElement, htmlAttributes);
	setAttributes(document.body, bodyAttributes);
	const sheet = new CSSStyleSheet();
	sheet.replaceSync(css);
	// Fonts and the root font size come from the sheets of the document.
	document.adoptedStyleSheets = [sheet];
	const context = new FlowContext({ handlerClasses: [] });
	context.axes = flowAxes(writingMode, direction);
	context.styleCache = new StyleCache([sheet]);
	context.styles = [sheet];
	const pseudoElements = new PseudoElements(context);
	walkSheets([sheet], (rule, wrappers) => {
		if (rule.selectorText !== undefined) pseudoElements.matchRule({ rule, wrappers });
	});
	const container = document.createElement("content-measure");
	const slot = container.setupEmpty([sheet]);
	container.applyPrincipalWritingMode(context.axes);
	slot.setAttribute("data-hides-floats", "");
	document.body.append(container);

	async function measure({ nodes, overrides, width, isContinued, blockSizes: [first, next], pageCount, allOffsets }) {
		const { content, copies, ids } = createContent(nodes);
		await Promise.all(copies.filter(({ localName }) => localName === "img").map(image => image.decode().catch(() => {})));
		slot.replaceChildren(content);
		removeTypedAttribute(slot, "data-measure-margin");
		slot.removeAttribute("data-one-column");
		const pseudos = pseudoElements.beforeMeasure({ root: slot });
		// The parent numbers what it creates for them in the same order.
		let id = nodes.length;
		for (const { synthetic } of pseudos) {
			ids.set(synthetic, id++);
			ids.set(synthetic.firstChild, id++);
		}
		container.applyConstraintSpace({ availableInlineSize: width });
		context.styleEpoch++;
		const root = new DOMLayoutNode(slot);
		root.context = context;
		if (overrides.length) readMargins(root, new Set(overrides.map(([id]) => copies[id] ?? slot)));
		for (const [id, name, value] of overrides) setTypedAttribute(copies[id] ?? slot, name, value);
		// Layout is what starts loading the fonts that the content uses.
		void slot.offsetHeight;
		await document.fonts.ready;
		context.layoutEpoch++;
		const blockSizes = mergeColumns(root);
		const origin = root.blockEdges.start + (isContinued ? root.edges.blockStart : 0);
		const pages = { origin, first, next, count: pageCount };
		return {
			box: readBox(root, ids, allOffsets ? null : pages, blockSizes),
			counterStyles: Array.from(ids).flatMap(([node, id]) => {
				const style = node?.nodeType === Node.ELEMENT_NODE && readCounterStyle(node);
				return style ? [[id, style]] : [];
			}),
			pseudos: pseudos.map(({ el, which, text, quotes, display, relocates }) => (
				{ el: ids.get(el), which, text, quotes, display, relocates })),
		};
	}

	let queue = Promise.resolve();
	port.onmessage = ({ data }) => {
		queue = queue
			.then(() => measure(data))
			.then(reply => port.postMessage(reply), error => port.postMessage({ error: error.message }));
	};
}
