import { listItems, listStart, isList } from "../fragmentation/list-numbers.js";
import { SourceOrder } from "../fragmentation/source-order.js";
import { findChildBreakToken, isForcedBreakValue, splitValue } from "../fragmentation/tokens.js";
import { flowAxes } from "../layout/flow-axes.js";
import { MeasuredNode } from "../layout/measured-node.js";
import { isPersistent } from "../markers.js";
import { hasNonCollapsibleText } from "../styles/css-values.js";
import { INLINE_CLOSE_TAG, INLINE_OPEN_TAG, INLINE_TEXT } from "./collect-inlines.js";
import { InternalPasses } from "./internal-passes.js";
import { UnmeasuredError } from "./line-box.js";
import { Measurer } from "./measurer.js";
import { findSegments } from "./segments.js";
import { hasFloat, resumedCounters, usedContent } from "./used-content.js";
import "../components/content-measure.js";

/** One for the frame to measure while its last reply is on the way. */
const SEGMENTS_AHEAD = 2;
const NO_COUNTERS = { display: "", counterReset: "none", counterSet: "none", counterIncrement: "none", content: "none" };
const HTML_NS = "http://www.w3.org/1999/xhtml";

/**
 * Layout reads these from the first box of the next segment on its way to the
 * break before it, which discards them.
 */
const UNMEASURED_VALUES = {
	isInlineNode: false,
	isAtomicInline: false,
	isColumnSpanner: false,
	isReplacedElement: false,
	isMathRoot: false,
	isScrollable: false,
	hasOverflowHidden: false,
	hasOrthogonalFlow: false,
	establishesBlockFormattingContext: true,
	marginBlockStart: 0,
	clear: "none",
	blockEdges: { start: 0, end: 0 },
};

/**
 * Content between forced breaks, which is measured at once.
 *
 * @typedef {object} Segment
 * @property {Node[]} nodes
 * @property {MeasuredNode} box - Its first box. Until the segment is measured
 *   it has only the values that pick its page.
 * @property {{ width: number, reply: Promise<object> }|null} ahead
 */

/**
 * What a break leaves of the content that was measured.
 *
 * @typedef {object} Remainder
 * @property {Set<Node>} finished
 * @property {Map<Node, number>} cuts - Characters used of a text node
 * @property {Map<Element, [string, string][]>} attributes - For the elements the break splits
 * @property {{ before: Map<Node, string>, end: Map<Node, string> }} counters - The `counter-set`
 *   values at the break, by the node they go before or the parent they go at the end of
 * @property {boolean} hasWhole - Whether a box is resumed with all of its content, as a table is
 * @property {Map<Element|null, number>} margins - Block-start margins to measure with beside a split or moved float
 */

/**
 * One layout of the content the root holds.
 *
 * @typedef {object} Measurement
 * @property {Node[]} nodes
 * @property {import("../fragmentation/constraint-space.js").ConstraintSpace[]} spaces
 * @property {Remainder} remainder
 * @property {boolean} isContinued - Whether earlier pages hold the start of the root
 * @property {boolean} allOffsets
 * @property {MeasuredNode[]} hiddenFloats
 * @property {object} [box] - The reply
 * @property {Node[]} [sources] - Of the nodes in the reply, by index
 */

/**
 * @param {import("../fragmentation/tokens.js").BlockBreakToken|null} breakToken
 * @param {Node|null} root - What holds the content
 * @param {object} [options]
 * @param {import("../fragmentation/counter-state.js").CounterSnapshot|null} [options.counters] - Values at the break
 * @param {Remainder} [options.previous] - Of an earlier break in the same content. A
 *   box that finished in parallel has no text offset in the later tokens.
 * @returns {Remainder}
 */
function remainderAt(breakToken, root, { counters: snapshot = null, previous } = {}) {
	const { boxes, finished: used, texts, shifts, whole } = usedContent(breakToken);
	const finished = new Set([...previous?.finished ?? [], ...used]);
	const cuts = new Map(previous?.cuts);
	const attributes = new Map();
	for (const { node, child, token } of boxes) {
		const entries = [["data-resumed", splitValue(token)]];
		if (isList(node)) {
			const rest = node.children.slice(child ? node.children.indexOf(child) : 0);
			const items = [...listItems(rest, token, ({ element }) => !finished.has(element))];
			if (items.length) entries.push(["start", listStart(node, items)]);
		}
		attributes.set(node.element, entries);
	}
	for (const { node, textOffset } of texts) {
		for (const { type, domNode, element, startOffset, endOffset } of node.inlineItemsData.items) {
			if (endOffset <= textOffset) finished.add(domNode ?? element);
			else if (startOffset >= textOffset) continue;
			else if (type === INLINE_TEXT) cuts.set(domNode, textOffset - startOffset);
			else if (type === INLINE_OPEN_TAG) attributes.set(element, [["data-resumed", ""]]);
		}
		// Collapsed white space between them has no item.
		const resumed = node.childNodes.find(child => !finished.has(child));
		for (let child = node.childNodes[0]; child && child !== resumed; child = child.nextSibling) finished.add(child);
	}
	const counters = { before: new Map(), end: new Map() };
	// A box with all of its content counts it again.
	const before = snapshot?.starts.get(whole) ?? snapshot;
	for (const [{ node, child }, values] of resumedCounters(boxes, used, before)) {
		const parent = node === boxes[0].node ? root : node.element;
		const next = child?.isInlineNode ? child.childNodes.find(entry => !finished.has(entry)) : child?.element;
		if (next?.parentNode === parent) counters.before.set(next, values.counters);
		else counters.end.set(parent, values.counters);
	}
	const margins = new Map(shifts.filter(({ node }) => node !== breakToken.node).map(({ node, margin }) => [node.element, margin]));
	if (hasFloat(breakToken)) margins.set(null, 0);
	return { finished, cuts, attributes, counters, margins, hasWhole: whole !== null };
}

/** The attributes to send, without event handlers. */
function attributesOf(element) {
	return Array.from(element.attributes, ({ name, value, namespaceURI }) => [name, value, namespaceURI])
		.filter(([name]) => !name.startsWith("on"));
}

function cssOf(sheet) {
	return Array.from(sheet.cssRules, rule => rule.cssText).join("\n");
}

/** An open shadow tree, without its content. */
function copyShadowRoot({ host, slotAssignment, adoptedStyleSheets }, parent) {
	if (slotAssignment === "manual") throw new Error(`The frame cannot measure the manually assigned slots of ${host.localName}`);
	return { parent, shadowSheets: adoptedStyleSheets.map(cssOf) };
}

/**
 * Copy content into a list that can be sent to the frame. A closed shadow tree
 * cannot be read, so its host is measured without it.
 *
 * @param {Node[]} content
 * @param {Node} root - What holds the content
 * @param {Remainder} remainder - Leaves out what is before a break
 * @returns {{ nodes: object[], sources: Node[] }} The source of each entry has the same index, and is null for one that only holds counter values
 */
function copyContent(content, root, remainder) {
	const nodes = [];
	const sources = [];
	const addCounters = (value, parent) => {
		if (!value) return;
		const style = `position: absolute !important; counter-increment: none !important; counter-set: ${value} !important`;
		nodes.push({ parent, tag: "used-content", attributes: [["style", style]] });
		sources.push(null);
	};
	const visit = (node, parent) => {
		if (node.nodeType === Node.COMMENT_NODE || remainder.finished.has(node)) return;
		addCounters(remainder.counters.before.get(node), parent);
		const id = sources.push(node) - 1;
		if (node.nodeType === Node.TEXT_NODE) {
			nodes.push({ parent, text: node.data.slice(remainder.cuts.get(node) ?? 0) });
			return;
		}
		const namespace = node.namespaceURI === HTML_NS ? undefined : node.namespaceURI;
		if (node.localName === "script") {
			// It stays as an empty element, because selectors can count it.
			nodes.push({ parent, namespace, tag: "script", attributes: [] });
			return;
		}
		const attributes = attributesOf(node).concat(remainder.attributes.get(node) ?? []);
		const isDefined = customElements.get(node.localName) !== undefined;
		nodes.push({ parent, namespace, tag: node.localName, isDefined, attributes });
		if (node.shadowRoot) {
			nodes.push(copyShadowRoot(node.shadowRoot, id));
			const shadowId = sources.push(node.shadowRoot) - 1;
			for (const child of node.shadowRoot.childNodes) visit(child, shadowId);
		}
		for (const child of node.childNodes) visit(child, id);
		addCounters(remainder.counters.end.get(node), id);
	};
	for (const node of content) visit(node, null);
	addCounters(remainder.counters.end.get(root), null);
	return { nodes, sources };
}

/**
 * The text offsets of the lines in the whole text of an anonymous box. What is
 * left can be all inline, and then has the white space between its elements
 * that is left out beside blocks.
 */
function wholeOffsets(node, { items, values }, { remainder, sources }) {
	const sourceOf = ({ domNode, element }) => sources[domNode ?? element];
	const texts = items.filter(({ type }) => type !== INLINE_OPEN_TAG && type !== INLINE_CLOSE_TAG);
	const { items: wholeItems, textContent } = node.inlineItemsData;
	const starts = new Map(wholeItems.map(({ domNode, element, startOffset }) => [domNode ?? element, startOffset]));
	return values.lines.offsets.map(offset => {
		if (offset === null || Number.isNaN(offset)) return offset;
		const item = texts.find(item => item.endOffset > offset && starts.has(sourceOf(item)));
		if (!item) return textContent.length;
		const source = sourceOf(item);
		return starts.get(source) + (remainder.cuts.get(source) ?? 0) + Math.max(0, offset - item.startOffset);
	});
}

/** Give the boxes that a break leaves the values measured for what is left. */
function updateBox(node, reply, measurement, lookahead = null) {
	const { finished, cuts } = measurement.remainder;
	const { values, children = [] } = reply;
	const isLeft = child => (child.element ? !finished.has(child.element) : child.childNodes.some(item => !finished.has(item)));
	const boxes = node.children.filter(child => child !== lookahead);
	const left = boxes.filter(isLeft);
	if (left.length !== children.length) throw new Error(`The frame measured other boxes in ${node.debugName}`);
	const offsets = reply.items && finished.size + cuts.size > 0 && { lines: { ...values.lines, offsets: wholeOffsets(node, reply, measurement) } };
	// Text left alone in the copy still has other boxes beside it here.
	const isCut = left.length < boxes.length;
	node.setMeasured({ ...values, ...offsets, ...(isCut && { isInlineFormattingContext: false }) });
	children.forEach((child, i) => {
		const childReply = isCut ? { ...child, values: { ...child.values, contentBoxExtent: null } } : child;
		updateBox(left[i], childReply, measurement);
	});
}

/** @returns {Measurement} */
function createMeasurement(nodes, spaces, remainder, isContinued) {
	return { nodes, spaces, remainder, isContinued, allOffsets: false, hiddenFloats: [] };
}

function hidesSame({ hiddenFloats }, floats) {
	return hiddenFloats.length === floats.length && floats.every(float => hiddenFloats.includes(float));
}

function hasCustomElements(content) {
	return Array.from(content.querySelectorAll("*")).some(({ localName }) => localName.includes("-") && customElements.get(localName));
}

function takesNoSpace({ values: { lines, blockSize, marginBlockStart, marginBlockEnd } }) {
	return !(lines?.count || blockSize || marginBlockStart || marginBlockEnd);
}

function isUniform([space, following]) {
	return space.availableInlineSize === following.availableInlineSize;
}

function openFrame(input, port) {
	const frame = document.createElement("iframe");
	frame.sandbox = "allow-scripts";
	frame.inert = true;
	frame.style.cssText = "position: fixed; top: 0; left: 0; border: 0; padding: 0; width: 0; height: 0; min-width: 0; min-height: 0";
	frame.onload = () => {
		frame.onload = null;
		const url = new URL("./frame-reader.js", import.meta.url).href;
		frame.contentWindow.postMessage({ input, url }, "*", [port]);
	};
	frame.srcdoc = `<!doctype html><body><script>
		window.onmessage = async ({ source, data, ports: [port] }) => {
			if (source !== parent) return;
			try {
				const { readFrame } = await import(data.url);
				await readFrame(data.input, port);
			} catch (error) {
				port.postMessage({ error: error.message });
			}
		};
	</script>`;
	document.body.append(frame);
	return frame;
}

/**
 * Measures content in an opaque-origin frame, which browsers can run on
 * another thread. The frame gets one segment at a time, and the width to lay
 * it out at. Pages are still laid out here, from the boxes it replies with.
 * The module graph must be served with CORS enabled.
 *
 * @returns {FrameMeasurer} Measurer for blocks, floats and text
 */
export class FrameMeasurer extends Measurer {
	#passes;
	#inheritWritingMode;
	/** Stands for body, as in the frame. */
	#slot;
	#hasColumns;
	/** @type {Segment[]} */
	#segments;
	/** Whether the first segment has no content, so that no page break follows it unless its boxes take up space. */
	#canJoinNext = false;
	#root = null;
	/** Index of the segment the root holds, and the width it was measured at. */
	#current = -1;
	#width;
	/** The nodes that were measured, and what those that count do. */
	#measured = new Set();
	#counterStyles = new Map();
	/** The break it was measured from. */
	#breakToken = null;
	/**
	 * The first has the floats in place, and the others are for the same page.
	 *
	 * @type {Measurement[]}
	 */
	#measurements = [];
	/** @type {Measurement} The one the boxes have the values of. */
	#applied;
	#frame = null;
	#port;
	/** The requests without a reply, oldest first. */
	#waiting = [];

	constructor(content, styles, context, { inheritWritingMode = false, isPageBased = false } = {}) {
		super(content, styles, context);
		this.#inheritWritingMode = inheritWritingMode;
		this.#passes = new InternalPasses(context);
		this.#passes.init({ isPageBased });
	}

	prepare() {
		this.styles = this.#passes.prepare(this.content, this.styles);
		this.#readRootStyle();
	}

	/** The first width depends on the writing mode, which an empty container has too. */
	#readRootStyle() {
		const container = document.createElement("content-measure");
		this.#slot = container.setupEmpty(this.styles);
		if (this.#inheritWritingMode) container.inheritPrincipalWritingMode();
		document.body.append(container);
		const { writingMode, direction, columnCount, columnWidth } = getComputedStyle(this.#slot);
		this.context.axes = flowAxes(writingMode, direction);
		this.#hasColumns = columnCount !== "auto" || columnWidth !== "auto";
		// Custom elements can create their shadow tree when they are connected.
		if (hasCustomElements(this.content)) {
			this.#slot.append(this.content);
			this.content.append(...this.#slot.childNodes);
		}
		container.remove();
	}

	restoreContent(input) {
		this.#passes.restoreContent(input);
	}

	/** The root holds the first box of the content until that is measured. */
	createRoot() {
		if (this.#root) return this.#root;
		const { flowElements, breakProps, boundaries: starting } = findSegments([...this.content.children], this.styles);
		// What follows a forced break can go in the next column of the same page.
		const boundaries = this.#hasColumns ? [0] : starting;
		const nodes = [...this.content.childNodes];
		const starts = boundaries.map(index => (index ? nodes.indexOf(flowElements[index]) : 0));
		this.indexSource();
		const prefix = flowElements.slice(0, boundaries[1]);
		this.#canJoinNext = boundaries.length > 1 &&
			!isForcedBreakValue(breakProps[boundaries[1]].breakBefore) &&
			!isForcedBreakValue(breakProps[boundaries[1] - 1].breakAfter) &&
			prefix.every((element, i) => breakProps[i].page === null && !element.children.length &&
				!hasNonCollapsibleText(element.textContent));
		this.#segments = boundaries.map((index, i) => {
			const { breakBefore = "auto", page = null, isFloating = false, position = "static" } = breakProps[index] ?? {};
			return {
				nodes: nodes.filter((node, at) => (at >= starts[i] && !(at >= starts[i + 1])) ||
					(node.nodeType === Node.ELEMENT_NODE && isPersistent(node))),
				box: new MeasuredNode(this.context, flowElements[index] ?? null, {
					...UNMEASURED_VALUES, breakBefore, page, isFloating, position,
				}),
				ahead: null,
			};
		});
		this.#root = new MeasuredNode(this.context, this.#slot, { page: null });
		this.#root.children = [this.#segments[0].box];
		return this.#root;
	}

	get hasLiveContent() {
		return this.#passes.hasLiveContent;
	}

	indexSource() {
		this.context.sourceOrder = new SourceOrder(this.content.childNodes);
	}

	isMeasured(element) {
		return this.#measured.has(element);
	}

	#counterStyleOf(element) {
		if (!this.isMeasured(element)) throw new Error(`The frame did not measure the counters of ${element.localName}`);
		return this.#counterStyles.get(element) ?? NO_COUNTERS;
	}

	counterStyle(element) {
		return this.#counterStyleOf(element);
	}

	liveContent(pseudo) {
		return this.#counterStyleOf(pseudo).content;
	}

	segmentFor(breakToken) {
		const next = this.#segments[this.#current + 1];
		const isNext = this.#current < 0 ||
			breakToken?.childBreakTokens.some(({ node, isBreakBefore }) => isBreakBefore && node === next?.box);
		return this.#current + (isNext ? 1 : 0);
	}

	#isMeasured(breakToken, width) {
		if (this.segmentFor(breakToken) !== this.#current || width !== this.#width) return false;
		return this.#breakToken === breakToken || !(breakToken?.followsRemovedFloat || hasFloat(breakToken));
	}

	/**
	 * Measure for the page that starts at a break, unless that is done. Boxes
	 * measured at the page's width stay right wherever earlier pages ended,
	 * except beside a float that a break split or moved.
	 *
	 * @param {import("../fragmentation/tokens.js").BlockBreakToken|null} breakToken
	 * @param {object} options
	 * @param {import("../fragmentation/constraint-space.js").ConstraintSpace[]} options.spaces - Of
	 *   the page and, as a forecast, the one after it
	 * @param {(box: MeasuredNode) => ConstraintSpace[]} options.spacesFrom - The
	 *   same for the segment that starts at a box
	 * @param {import("../fragmentation/counter-state.js").CounterSnapshot|null} [options.counters] - Counter
	 *   values at the break
	 * @param {boolean} [options.allOffsets] - Measure the page again, with the text offset of every line
	 * @param {MeasuredNode[]} [options.hiddenFloats] - Also measure the page without these floats
	 * @param {AbortSignal} [options.signal]
	 * @param {number} [options.timeout]
	 * @returns {Promise<boolean>} Whether there was something to measure
	 */
	async measure(breakToken, { spaces, spacesFrom, counters = null, allOffsets = false, hiddenFloats, signal, timeout = 10000 }) {
		const width = spaces[0].availableInlineSize;
		if (allOffsets || hiddenFloats) {
			await this.#measureAgain({
				allOffsets: allOffsets || this.#applied.allOffsets,
				hiddenFloats: hiddenFloats ?? this.#applied.hiddenFloats,
			}, signal, timeout);
			return true;
		}
		if (this.#isMeasured(breakToken, width)) return false;

		const index = this.segmentFor(breakToken);
		const isStart = index !== this.#current;
		const segment = this.#segments[index];
		// Boxes of earlier segments can continue in parallel (CSS Fragmentation §2.1).
		const kept = isStart ? this.#root.children.filter(box => box !== segment.box && findChildBreakToken(breakToken, box)) : [];
		const nodes = isStart ? [...kept.map(({ element }) => element), ...segment.nodes] : this.#applied.nodes;
		const measurement = createMeasurement(nodes, spaces, remainderAt(breakToken, this.content, isStart ? {} : { counters, previous: this.#applied.remainder }), breakToken !== null);
		// A fixed box is measured with every segment.
		if (isStart) for (const node of segment.nodes) measurement.remainder.finished.delete(node);
		const { ahead } = segment;
		segment.ahead = null;
		const isAhead = isStart && kept.length === 0 && ahead?.width === width;
		const reply = await this.#settle(isAhead ? ahead.reply : this.#request(measurement), signal, timeout);
		const { box } = reply;
		if (this.#current < 0 && this.#canJoinNext && box.children.every(takesNoSpace)) {
			// CSS Paged Media §8.1: no page boundary comes before the first box with a page name.
			const [{ nodes }, next] = this.#segments.splice(0, 2);
			this.#segments.unshift({ ...next, nodes: [...new Set([...nodes, ...next.nodes])] });
			this.#canJoinNext = false;
			return true;
		}
		const sources = this.#readSources(reply);
		if (isStart) {
			const next = this.#segments[index + 1];
			const created = box.children.slice(kept.length);
			const first = created.find(({ element }) => !sources[element] || !isPersistent(sources[element]));
			this.#root.children = [...kept, ...created.map(child => this.#createBox(child, sources, child === first ? segment.box : null))];
			if (next) this.#root.children.push(next.box);
		}
		this.#current = index;
		this.#width = width;
		this.#breakToken = breakToken;
		this.#measurements = [{ ...measurement, box, sources }];
		this.#apply(this.#measurements[0]);
		if (isUniform(spaces)) this.#requestAhead(spacesFrom);
		return true;
	}

	/** The source of each node in a reply, with the pseudo-elements that the frame found. */
	#readSources({ pseudos, counterStyles, sources }) {
		const entries = pseudos.map(entry => ({ ...entry, el: sources[entry.el] }));
		this.#passes.materializePseudos(entries);
		for (const { synthetic } of entries) sources.push(synthetic, synthetic.firstChild);
		this.#measured = new Set(sources);
		this.#counterStyles = new Map(counterStyles.map(([id, style]) => [sources[id], style]));
		return sources;
	}

	/** Measure the content that the root holds once more, for the same page. */
	async #measureAgain(options, signal, timeout) {
		const measurement = { ...this.#measurements[0], ...options };
		const reply = await this.#settle(this.#request(measurement), signal, timeout);
		const index = this.#measurements.findIndex(other => hidesSame(other, options.hiddenFloats));
		this.#measurements.splice(index < 0 ? this.#measurements.length : index, 1, { ...measurement, box: reply.box, sources: this.#readSources(reply) });
		this.#apply(this.#measurements[0]);
	}

	#apply(measurement) {
		updateBox(this.#root, measurement.box, measurement, this.#segments[this.#current + 1]?.box);
		this.#applied = measurement;
	}

	/** Throws for floats the content was not measured without, for `measure()` to do that. */
	hideFloats(floats) {
		const measurement = this.#measurements.find(other => hidesSame(other, floats));
		if (!measurement) throw new UnmeasuredError("The text was not measured without a float that moves", { hiddenFloats: floats });
		this.#apply(measurement);
	}

	showFloats() {
		const [shown] = this.#measurements;
		if (this.#applied !== shown) this.#apply(shown);
	}

	/** Ask for the next segments while pages of this one are laid out. */
	#requestAhead(spacesFrom) {
		const from = this.#current + 1;
		for (const segment of this.#segments.slice(from, from + SEGMENTS_AHEAD)) {
			const spaces = spacesFrom(segment.box);
			// Which of the two widths it starts at is not known yet.
			if (!isUniform(spaces)) return;
			const width = spaces[0].availableInlineSize;
			if (segment.ahead?.width === width) continue;
			const measurement = createMeasurement(segment.nodes, spaces, remainderAt(null, this.content), true);
			// As `remainderAt` does for the break before this box.
			if (segment.box.isFloating) measurement.remainder.margins.set(null, 0);
			segment.ahead = { width, reply: this.#request(measurement) };
		}
	}

	/** @param {Measurement} measurement */
	#request({ nodes: content, spaces, remainder, isContinued, allOffsets, hiddenFloats }) {
		const reply = new Promise((resolve, reject) => {
			const { nodes, sources } = copyContent(content, this.content, remainder);
			const idOf = element => (element ? sources.indexOf(element) : null);
			const overrides = [
				...Array.from(remainder.margins, ([element, margin]) => [idOf(element), "data-measure-margin", margin]),
				...hiddenFloats.map(({ element, marginBlockStart, blockSize }) =>
					[idOf(element), "data-measure-hidden", -(marginBlockStart + blockSize)]),
			];
			if (!this.#frame) this.#open();
			this.#waiting.push({ resolve: result => resolve({ ...result, sources }), reject });
			this.#port.postMessage({
				nodes, overrides, isContinued, width: spaces[0].availableInlineSize,
				// The page starts inside such a box, so its end cannot be expected.
				allOffsets: allOffsets || remainder.hasWhole,
				blockSizes: spaces.map(space => space.fragmentainerBlockSize),
				// A page of another width is measured again from where it starts.
				pageCount: isUniform(spaces) ? Infinity : 1,
			});
		});
		// An error is thrown when layout reaches the segment.
		reply.catch(() => {});
		return reply;
	}

	#open() {
		const { port1, port2 } = new window.MessageChannel();
		port1.onmessage = ({ data: { error, ...result } }) => {
			const { resolve, reject } = this.#waiting.shift();
			if (error) reject(new Error(error));
			else resolve(result);
		};
		this.#port = port1;
		const css = this.styles.map(cssOf).join("\n");
		const { writingMode, direction } = this.context.axes;
		this.#frame = openFrame({
			css, writingMode, direction,
			htmlAttributes: attributesOf(document.documentElement), bodyAttributes: attributesOf(document.body),
		}, port2);
	}

	async #settle(reply, signal, timeout) {
		const signals = [signal, timeout && AbortSignal.timeout(timeout)].filter(Boolean);
		const stop = AbortSignal.any(signals);
		try {
			return await Promise.race([reply, new Promise((_, reject) => {
				stop.throwIfAborted();
				stop.onabort = () => reject(stop.reason);
			})]);
		} catch (error) {
			this.release();
			throw error;
		} finally {
			stop.onabort = null;
		}
	}

	/** @param {MeasuredNode|null} node - The box, when a break token can name it already */
	#createBox({ element, children = [], childNodes = [], textContent, items }, sources, node) {
		node ??= new MeasuredNode(this.context, null);
		node.element = sources[element] ?? null;
		node.children = children.map(child => this.#createBox(child, sources, null));
		node.childNodes = childNodes.map(id => sources[id]);
		if (items) {
			node.inlineItemsData = {
				textContent,
				items: items.map(item => ({ ...item, element: sources[item.element], domNode: sources[item.domNode] })),
			};
		}
		return node;
	}

	applyConstraintSpace({ availableInlineSize }, { breakToken } = {}) {
		if (!this.#isMeasured(breakToken, availableInlineSize)) {
			throw new Error("Call await flow.measure() before each page");
		}
		this.showFloats();
	}

	getContentStyles() {
		return { sheets: this.styles };
	}

	get isActive() {
		return this.#frame !== null;
	}

	release() {
		if (this.#frame) {
			this.#port.onmessage = null;
			this.#port.close();
			this.#frame.remove();
			this.#frame = null;
		}
		for (const { reject } of this.#waiting.splice(0)) reject(new DOMException("Measurement stopped", "AbortError"));
		for (const segment of this.#segments ?? []) segment.ahead = null;
		return super.release();
	}

	destroy() {
		this.release();
		this.#passes.destroy();
	}
}
