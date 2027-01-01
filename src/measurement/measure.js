import { hasFloat, removeNode, resumedCounters, usedContent } from "./used-content.js";
import { StyleCache } from "../styles/style-cache.js";
import { AnonymousBlockBox } from "../layout/anonymous-block-box.js";
import { BLOCK_DISPLAYS, ElementLayoutNode, INLINE_DISPLAYS, isInlineContent } from "../layout/element-layout-node.js";
import { flowAxes } from "../layout/flow-axes.js";
import { isForcedBreakValue, splitValue } from "../fragmentation/tokens.js";
import { isPersistent } from "../markers.js";
import { hiddenDisplay, uaDisplay } from "../styles/ua-defaults.js";
import { FlowContext } from "../fragmentation/flow-context.js";
import { SourceOrder } from "../fragmentation/source-order.js";
import { copyAncestors } from "../components/content-measure.js";
import { hasNonCollapsibleText } from "../styles/css-values.js";
import { cascadedValue } from "../styles/css-wide-keywords.js";
import { hasComputedPage } from "../styles/computed-style-map.js";
import { collectDeclarations, elementDeclarations } from "../styles/rule-cascade.js";
import { removeTypedAttribute, setTypedAttribute } from "../styles/typed-attr.js";
import { InternalPasses } from "./internal-passes.js";
import { Measurer } from "./measurer.js";

export {
	measureElementBlockSize,
	measureElementInlineSize,
} from "./block-size.js";

// Layer identity of presentational hints, which sit below every author layer.
const PRESENTATIONAL_HINT = Symbol("presentational-hint");

const BREAK_PROPERTIES = ["break-before", "break-after", "page", "float", "position", "column-span"];

/**
 * Resolve break-before, break-after, and page values for top-level elements,
 * and whether they are in flow, by walking CSSStyleSheet rules and matching
 * selectors.
 * Works on elements in a DocumentFragment (no live DOM needed).
 *
 * A value that cannot be read off the document — `var()`, or a rule in a
 * group the walk does not evaluate — resolves as `auto`. The element then
 * starts no segment of its own, and layout reads its break properties from
 * computed style inside the segment that holds it.
 *
 * @param {Element[]} elements — top-level child elements
 * @param {CSSStyleSheet[]} styles — adopted stylesheets
 * @param {Map<Element, string|null>} displays - From resolveDisplayValues()
 * @returns {{ breakBefore: string, breakAfter: string, page: string|null, isInFlow: boolean, columnSpan: string|null }[]}
 */
function resolveBreakProperties(elements, styles, displays) {
	const rules = collectDeclarations(styles, BREAK_PROPERTIES);
	// Inherit: the parent is the flow root, whose own values are not read
	// here, so it resolves as `auto`. For `page` that names the same page,
	// because `auto` uses the parent's.
	const defaults = { initial: "auto", unresolved: "auto" };

	return elements.map((el) => {
		const declared = elementDeclarations(el, rules);
		const value = (property) => cascadedValue(declared(property), defaults);
		const page = value("page");
		const float = cascadedValue(declared("float"), { initial: "none", unresolved: "auto" });
		const position = cascadedValue(declared("position"), { initial: "static", unresolved: "auto" });
		return {
			breakBefore: value("break-before"),
			breakAfter: value("break-after"),
			page: page === "auto" || INLINE_DISPLAYS.has(displays.get(el)) ? null : page,
			isInFlow: float === "none" && ["static", "relative", "sticky"].includes(position),
			columnSpan: value("column-span") === "all" ? "all" : null,
		};
	});
}

/**
 * Resolve effective `display` for elements in a DocumentFragment.
 * getComputedStyle is unreliable off-document, so match rules manually.
 *
 * @param {Element[]} elements — top-level child elements
 * @param {import("../styles/rule-cascade.js").CollectedRules} rules — the
 *   adopted stylesheets' `display` declarations
 * @returns {Map<Element, string|null>} Null where the value cannot be read
 *   off the document
 */
function resolveDisplayValues(elements, rules) {
	const resolve = (el) => {
		const declarations = elementDeclarations(el, rules)("display");
		const hidden = hiddenDisplay(el);
		if (hidden) declarations.unshift({ value: hidden, layer: PRESENTATIONAL_HINT, rank: -1 });
		return cascadedValue(declarations, {
			// CSS Display 3 §2: not inherited, initial `inline`.
			initial: "inline",
			// The parent is the body stand-in, which always generates a box.
			parent: "block",
			ua: uaDisplay(el) ?? (UA_BLOCK_TAGS.has(el.localName) ? "block" : "inline"),
		});
	};
	return new Map(elements.map((el) => [el, resolve(el)]));
}

/**
 * @param {Element} el
 * @param {Node} end - The ancestor to stop at
 * @param {(el: Element) => string|null} display - Null when uncertain
 * @returns {boolean} Whether `el` or an ancestor of it may not be displayed
 */
function isHidden(el, end, display) {
	return el !== end && ([null, "none"].includes(display(el)) || isHidden(el.parentNode, end, display));
}

/**
 * The outermost elements that style sheets or inline styles make fixed, but
 * for those that are not displayed.
 *
 * @param {Iterable<Node>} nodes - Top-level source nodes
 * @param {import("../styles/rule-cascade.js").CollectedRules} rules - With
 *   the `position` and `display` declarations
 * @returns {Element[]}
 */
function findFixedElements(nodes, rules) {
	const selectors = rules.rules
		.filter(({ declared }) => declared.position?.value === "fixed")
		.map(({ selector }) => selector);
	// Measurement adds the pseudo elements, so the first index has none.
	const selector = `:is(${["[style*=fixed i]", ...selectors].join(",")}):not(frag-pseudo)`;
	const display = (el) => resolveDisplayValues([el], rules).get(el);
	const fixed = [];
	for (const node of nodes) {
		if (node.nodeType !== Node.ELEMENT_NODE) continue;
		for (const el of [node, ...node.querySelectorAll(selector)]) {
			if (!el.matches(selector) || fixed.at(-1)?.contains(el)) continue;
			const position = cascadedValue(elementDeclarations(el, rules)("position"), { initial: "static" });
			if (position === "fixed" && !isHidden(el, node.parentNode, display)) fixed.push(el);
		}
	}
	return fixed;
}

// HTML elements whose UA display is block-level whatever their attributes.
const UA_BLOCK_TAGS = new Set([
	"address", "article", "aside", "blockquote", "center", "dd", "details", "div",
	"dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2",
	"h3", "h4", "h5", "h6", "header", "hgroup", "hr", "li", "main", "menu", "nav",
	"ol", "p", "pre", "search", "section", "table", "ul",
]);
const HTML_NS = "http://www.w3.org/1999/xhtml";

/**
 * Whether a connected top-level element generates a block box, read from the
 * cascade so building a segment's children forces no style update after the
 * handlers' `beforeMeasure` writes. The match runs against the live
 * element, so a class, attribute or inline style a handler wrote counts.
 *
 * Null where only computed style can tell: a `var()` or unevaluated group
 * wins, `inherit` takes the slot's value, a UA display this table does not
 * know, an open shadow root's `:host` rules, or a value that is not
 * block-level, which blockification could change (CSS Display 3 §2.7). A
 * closed shadow root's `:host` display is out of reach and goes unread.
 *
 * @param {Element} el
 * @param {import("../styles/rule-cascade.js").CollectedRules} rules - The
 *   measurement sheets' `display` declarations
 * @returns {boolean|null}
 */
function cascadedGeneratesBlock(el, rules) {
	if (el.shadowRoot) return null;
	const declarations = elementDeclarations(el, rules)("display");
	if (el.hasAttribute("hidden")) {
		// HTML §15.3.1: `until-found` and `embed` keep their box.
		if (el.localName === "embed" || el.getAttribute("hidden").toLowerCase() === "until-found") {
			return null;
		}
		declarations.unshift({ value: "none", layer: PRESENTATIONAL_HINT, rank: -1 });
	}
	const html = el.namespaceURI === HTML_NS;
	const ua = uaDisplay(el) ?? (html && UA_BLOCK_TAGS.has(el.localName) ? "block" : null);
	// Only the outer display is read: "block" stands for any block-level UA box.
	const display = cascadedValue(declarations, { initial: "inline", parent: null, ua });
	if (display === null) return null;
	const keyword = display.trim().toLowerCase();
	if (keyword === "none") return false;
	return BLOCK_DISPLAYS.has(keyword) ? true : null;
}

/**
 * Whether a top-level element is inline-level and has inline content beside it.
 *
 * @param {Element} el
 * @param {Map<Element, string|null>} displays - From resolveDisplayValues()
 * @returns {boolean}
 */
function sharesLines(el, displays) {
	if (!INLINE_DISPLAYS.has(displays.get(el))) return false;
	return ["previousSibling", "nextSibling"].some((step) => {
		let node = el[step];
		while (node && (displays.has(node) ? SKIP_DISPLAYS.has(displays.get(node)) : !isText(node))) node = node[step];
		return node && (isText(node) || INLINE_DISPLAYS.has(displays.get(node)));
	});
}

function isText(node) {
	return node.nodeType === Node.TEXT_NODE && hasNonCollapsibleText(node.data);
}

/**
 * Find segment boundaries among top-level children.
 * A segment boundary starts at index i (i > 0) when:
 * - child[i] has forced break-before
 * - child[i-1] has forced break-after
 * - adjacent leaf boxes, both in flow, have different page names
 *
 * @param {{ breakBefore: string, breakAfter: string, page: string|null, isInFlow: boolean, columnSpan: string|null }[]} props
 * @param {Element[]} elements - Top-level flow elements.
 * @param {Map<Element, string|null>} displays - From resolveDisplayValues()
 * @returns {number[]} — start indices of each segment (always starts with 0)
 */
function findSegmentBoundaries(props, elements, displays) {
	const boundaries = [0];
	for (let i = 1; i < props.length; i++) {
		if (sharesLines(elements[i], displays)) continue;
		if (
			isForcedBreakValue(props[i].breakBefore) ||
			isForcedBreakValue(props[i - 1].breakAfter) ||
			// CSS Page §8.1: a descendant can override either edge name.
			// Keep both boxes mounted until layout can compare their used names.
			(props[i].page !== props[i - 1].page &&
				props[i].isInFlow && props[i - 1].isInFlow &&
				!elements[i].childElementCount && !elements[i - 1].childElementCount)
		) {
			boundaries.push(i);
		}
	}
	return boundaries;
}

// The content of a multicol root is in the token of its column flow.
function topLevelTokens({ childBreakTokens }) {
	const [first] = childBreakTokens;
	return first?.node?.isColumnFlow ? first.childBreakTokens : childBreakTokens;
}

/**
 * The top-level elements a segment swap must keep measurable: those whose
 * box still has content to lay out — its own, or a parallel flow past its
 * block-end (CSS Fragmentation §2.1) — and those a handler moved or that are
 * absolutely positioned, which content after them can outrun. A box that
 * finished is released.
 */
function unfinishedElements(breakToken) {
	const elements = new Set();
	for (const token of topLevelTokens(breakToken)) {
		if ((token.isBreakBefore && !token.isDeferred && !token.isAbsolute) || token.isComplete) continue;
		if (token.node?.element) elements.add(token.node.element);
	}
	return elements;
}

// Segment index for a persistent element: live in every segment.
const PERSISTENT = -1;

const SKIP_TAGS = new Set(["script", "style", "template"]);
const SKIP_DISPLAYS = new Set(["table-column", "table-column-group", "none"]);
const EMBEDDED_SHEETS = "style, link";

/**
 * Measures DOM content with the browser — owns the <content-measure>
 * lifecycle for layout.
 *
 * Handles creating, populating, and destroying measurement containers.
 * When top-level children have forced breaks, splits measurement into
 * segments so the browser only lays out one segment at a time.
 *
 * @param {DocumentFragment} content - Content to measure
 * @param {CSSStyleSheet[]} styles - Stylesheets applied during measurement
 * @param {import('../fragmentation/flow-context.js').FlowContext} [context] - Owning flow context
 * @param {{ inheritWritingMode?: boolean }} [options] - Measurement options
 * @returns {DOMMeasurer} DOM measurement coordinator
 */
export class DOMMeasurer extends Measurer {
	#measureElement = null;
	#slot = null;
	#contentStyles = null;
	#segments = null;
	#currentSegment = 0;
	#allElements = null;
	#nodeMap = new Map();
	/** @type {Map<Node, AnonymousBlockBox>} Keyed by the first inline node */
	#inlineNodes = new Map();
	#allNodes = null;
	#flowElements = null;
	#breakProps = null;
	/** @type {import("../styles/rule-cascade.js").CollectedRules|null} */
	#rules = null;
	#persistent = [];
	/** @type {Element[]} */
	#fixedElements = [];
	#nodes = null;
	#segmentOf = null;
	#activatedElements = new WeakSet();
	/** @type {(() => void)[]} */
	#removed = [];
	// Whether the content taken out is behind the resume point.
	#isStale = false;
	#isRearranged = false;
	#resumePoint = null;
	/** @type {Element[]} */
	#resumedElements = [];
	/** @type {Element[]} */
	#counterMarkers = [];
	/** @type {Element[]} */
	#shiftedElements = [];
	/** @type {Element[]} */
	#hiddenFloats = [];
	// Whether measurement has resumed partway through the content.
	#hasResumed = false;
	// Pending input for afterMeasure().
	#unsettled = null;
	#onResourceLoad = () => {
		this.context.layoutEpoch++;
	};

	#inheritWritingMode;
	#internalPasses;

	/**
	 * @param {DocumentFragment} content
	 * @param {CSSStyleSheet[]} styles
	 * @param {import('../fragmentation/flow-context.js').FlowContext} [context]
	 *   the owning flow's context; its handlers drive measurement hooks and
	 *   every layout node created here carries it. Defaults to a context
	 *   without handlers for flow-less callers.
	 * @param {object} [options]
	 * @param {boolean} [options.inheritWritingMode=false] - Take the principal
	 *   writing mode and direction from the document the container is attached
	 *   to, where a flow without page boxes places its fragmentainers. Page
	 *   flows leave it off: their principal writing mode comes from the
	 *   content's own body/html rules.
	 * @param {boolean} [options.isPageBased=false]
	 * @param {boolean} [options.emulatePrintPixelRatio=true]
	 */
	constructor(
		content,
		styles,
		context = new FlowContext(),
		{ inheritWritingMode = false, isPageBased = false, emulatePrintPixelRatio = true } = {},
	) {
		super(content, styles, context);
		this.#inheritWritingMode = inheritWritingMode;
		this.#internalPasses = new InternalPasses(context);
		this.#internalPasses.init({ isPageBased, emulatePrintPixelRatio });
	}

	get #handlers() {
		return this.context.handlers;
	}

	#createNode(el) {
		const node = new ElementLayoutNode(el);
		node.context = this.context;
		return node;
	}

	/** Also run the internal passes, around the handlers. */
	prepare() {
		// User rule hooks run first so internal passes (including PseudoElements)
		// see handler-injected rules; StyleResolver stamps before user
		// prepareContent so sibling selectors survive node relocation.
		const userRules = this.#handlers.processRules(this.styles);
		const internalRules = this.#internalPasses.processRules(userRules.styles, userRules.injectedSheet);
		this.styles = internalRules.styles;
		this.#handlers.setInjectedSheet(internalRules.injectedSheet);
		this.#internalPasses.prepareBeforeHandlers({ content: this.content });
		this.#handlers.prepareContent({ content: this.content });
	}

	/**
	 * Create the <content-measure> and lay out the prepared content in it. If
	 * multiple segments are detected, only the first segment's content is
	 * measured.
	 *
	 * @param {(() => import('../fragmentation/constraint-space.js').ConstraintSpace|null)|null} [resolveConstraintSpace]
	 *   called once the principal writing mode is known, for the space to
	 *   measure against; it runs after that read so page sides and page
	 *   geometry can depend on it
	 * @returns {Element} the content root (slot element)
	 */
	setup(resolveConstraintSpace = null) {
		this.refreshStyleCache();
		this.indexSource();

		const elements = Array.from(this.content.children);
		this.#allElements = elements;
		this.#persistent = elements.filter((el) => isPersistent(el) || this.#fixedElements.includes(el));
		const persistentSet = new Set(this.#persistent);

		// Resolve break properties only for non-persistent elements
		const displays = resolveDisplayValues(elements, this.#rules);
		// A skip-tag element generates no box, and #buildSegmentChildren drops
		// it when the segment's children are built. Left in the flow list it
		// would still take break properties and split a run of same-named pages
		// around content that never composes.
		const flowElements = elements.filter(
			(el) =>
				!persistentSet.has(el) &&
				!SKIP_DISPLAYS.has(displays.get(el)) &&
				!SKIP_TAGS.has(el.tagName.toLowerCase()),
		);
		this.#breakProps = resolveBreakProperties(flowElements, this.styles, displays);
		const boundaries = findSegmentBoundaries(this.#breakProps, flowElements, displays);

		if (boundaries.length <= 1) {
			return this.#setupSingle(resolveConstraintSpace);
		}
		return this.#setupSegmented(boundaries, flowElements, resolveConstraintSpace);
	}

	#setupSingle(resolveConstraintSpace) {
		const measurer = this.#createMeasurer();
		measurer.injectFragment(this.content, this.styles);
		document.body.appendChild(measurer);

		// Every write lands before the one reflow: the host's principal writing
		// mode, the width (when known, so the browser never lays out at the
		// contained 0px host size), which handlers with auxiliary measurers
		// receive at the same time, then the handlers' DOM mutations.
		this.#readPrincipalWritingMode(measurer);
		const constraintSpace = resolveConstraintSpace?.() ?? null;
		if (constraintSpace) this.#applyConstraintSpace(measurer, constraintSpace);
		const input = { root: measurer.contentRoot, segment: 0, pass: this.context.layoutPass };
		this.#internalPasses.beforeMeasure(input);
		this.#handlers.beforeMeasure(input);
		this.#fixedElements = findFixedElements(measurer.contentRoot.childNodes, this.#rules);
		void measurer.offsetHeight;

		this.#measureElement = measurer;
		this.#contentStyles = measurer.getContentStyles();

		this.#internalPasses.afterMeasure(input);
		this.#handlers.afterMeasure(input);
		this.context.layoutEpoch++;

		return measurer.contentRoot;
	}

	#setupSegmented(boundaries, flowElements, resolveConstraintSpace) {
		this.#segments = [];
		for (let i = 0; i < boundaries.length; i++) {
			const start = boundaries[i];
			const end = i + 1 < boundaries.length ? boundaries[i + 1] : flowElements.length;
			this.#segments.push({ start, end });
		}

		this.#allNodes = [];
		for (const el of this.#allElements) {
			const node = this.#createNode(el);
			this.#nodeMap.set(el, node);
			this.#allNodes.push(node);
		}

		// #segments indices are into flowElements, not #allElements.
		// Store the flow elements list for segment operations.
		this.#flowElements = flowElements;
		this.#indexNodes();

		for (let i = 1; i < this.#segments.length; i++) {
			const boundaryIdx = this.#segments[i].start;
			const el = flowElements[boundaryIdx];
			const node = this.#nodeMap.get(el);
			node.breakBefore = this.#breakProps[boundaryIdx].breakBefore;
			node.page = this.#breakProps[boundaryIdx].page;
			node.columnSpan = this.#breakProps[boundaryIdx].columnSpan;
		}

		// The container starts empty; #arrange fills it with the first
		// segment's share of the content.
		const measurer = this.#createMeasurer();
		measurer.setupEmpty(this.styles);
		document.body.appendChild(measurer);
		this.#readPrincipalWritingMode(measurer);
		const constraintSpace = resolveConstraintSpace?.() ?? null;
		if (constraintSpace) this.#applyConstraintSpace(measurer, constraintSpace);

		this.#measureElement = measurer;
		this.#arrange(0, null);
		this.#settle();
		// Empty unnamed prefixes generate no page boundary (CSS Page §8.1): the first
		// named box must be connected before layout can descend into it.
		while (this.#mergeEmptyInitialSegment()) {
			this.#arrange(0, null);
			this.#settle();
		}
		this.#contentStyles = measurer.getContentStyles();

		return measurer.contentRoot;
	}

	#mergeEmptyInitialSegment() {
		if (this.#segments.length < 2) return false;
		const first = this.#segments[0];
		const next = this.#segments[1];
		if (
			isForcedBreakValue(this.#breakProps[next.start].breakBefore) ||
			isForcedBreakValue(this.#breakProps[first.end - 1].breakAfter)
		)
			return false;
		for (let i = first.start; i < first.end; i++) {
			if (this.#breakProps[i].page !== null) return false;
			const element = this.#flowElements[i];
			const style = getComputedStyle(element);
			if (
				element.children.length > 0 ||
				hasNonCollapsibleText(element.textContent) ||
				this.context.axes.blockSize(element.getBoundingClientRect()) > 0 ||
				parseFloat(style.marginBlockStart) ||
				parseFloat(style.marginBlockEnd)
			)
				return false;
		}
		this.#mergeNextSegment(0);
		return true;
	}

	#mergeNextSegment(segIndex) {
		const [next] = this.#segments.splice(segIndex + 1, 1);
		this.#segments[segIndex].end = next.end;
		for (const [node, segment] of this.#segmentOf) {
			if (segment > segIndex) this.#segmentOf.set(node, segment - 1);
		}
	}

	/**
	 * Index the top-level content once: the canonical document order, which
	 * every arrangement is rebuilt from, and the segment each node belongs
	 * to. Persistent elements belong to every segment. A node that is not a
	 * flow element — whitespace, <style>, display: none — travels with the
	 * flow element it follows.
	 */
	#indexNodes() {
		this.#nodes = Array.from(this.content.childNodes);
		this.#segmentOf = new Map();
		const segmentOfFlow = new Map();
		for (let s = 0; s < this.#segments.length; s++) {
			const { start, end } = this.#segments[s];
			for (let i = start; i < end; i++) segmentOfFlow.set(this.#flowElements[i], s);
		}
		const persistentSet = new Set(this.#persistent);
		let segIndex = 0;
		for (const node of this.#nodes) {
			if (persistentSet.has(node)) {
				this.#segmentOf.set(node, PERSISTENT);
				continue;
			}
			if (segmentOfFlow.has(node)) segIndex = segmentOfFlow.get(node);
			this.#segmentOf.set(node, segIndex);
		}
	}

	/**
	 * Arrange the measurement container for `segIndex`, re-partitioning every
	 * top-level node from the canonical order: live in the slot are this
	 * segment's flow elements, the persistent elements, and any earlier box
	 * the break token leaves unfinished — a parallel flow (CSS Fragmentation
	 * §2.1) laid out alongside this segment. The rest is detached; #nodes
	 * holds it and remembers where it goes.
	 *
	 * The arrangement is a function of (segIndex, breakToken) alone, so
	 * stepping forward a segment and rewinding to an earlier one are the
	 * same operation.
	 */
	#arrange(segIndex, breakToken) {
		this.restore();
		this.#isRearranged = true;
		const keep = breakToken ? unfinishedElements(breakToken) : new Set();
		const slot = this.#measureElement.contentRoot;
		const activating = [];
		const kept = [];
		for (const node of this.#nodes) {
			const seg = this.#segmentOf.get(node);
			if (seg === PERSISTENT || seg === segIndex || (seg < segIndex && keep.has(node))) {
				kept.push(node);
				if (node.nodeType === Node.ELEMENT_NODE && !this.#activatedElements.has(node)) {
					activating.push(node);
				}
			} else {
				node.remove();
			}
		}
		// The kept nodes end the slot in canonical order, after any node the
		// slot holds that measurement does not own. A node already followed by
		// its canonical successor stays attached: re-inserting it would restyle
		// its subtree, and counter-bearing content dirties the document's
		// counters.
		let next = null;
		for (let i = kept.length - 1; i >= 0; i--) {
			const node = kept[i];
			if (node.parentNode !== slot || node.nextSibling !== next) slot.insertBefore(node, next);
			next = node;
		}
		this.#currentSegment = segIndex;

		const input = { root: slot, segment: segIndex, pass: this.context.layoutPass };
		this.#internalPasses.beforeMeasure(input);
		this.#handlers.beforeMeasure(input);
		this.context.styleEpoch++;
		// The next segment's boundary node is exposed to layout as a
		// disconnected lookahead. Margin collapsing can cache its child tree
		// before handlers materialize pseudos when the segment becomes active.
		// Refresh newly connected nodes once, after those DOM mutations. Later
		// arrangements retain their child identities for resumed break tokens.
		for (const element of activating) {
			this.#nodeMap.get(element)?.invalidateStructure();
			this.#activatedElements.add(element);
		}
		this.#unsettled = input;
	}

	// The one reflow of the arrangement, then its read phase. Writes after it
	// (a handler sheet, the composite) are deferred to composition so no
	// geometry read in the segment's layout forces a second one.
	#settle() {
		const input = this.#unsettled;
		if (!input) return;
		this.#unsettled = null;
		void this.#measureElement.offsetHeight;
		this.#internalPasses.afterMeasure(input);
		this.#handlers.afterMeasure(input);
		this.context.layoutEpoch++;
	}

	/**
	 * Arrange measurement for the fragment that resumes from `breakToken`.
	 * The flow calls this after every fragment — stepping forward when the
	 * token reaches the next segment's boundary child — and reflow() calls it
	 * with the token it rewound to, which steps back.
	 *
	 * The arrangement's reflow waits for the next `applyConstraintSpace()`, so
	 * the fragmentainer's inline size lands in the same layout. Until then
	 * only style may be read.
	 *
	 * @param {import('../fragmentation/tokens.js').BlockBreakToken|null} breakToken
	 * @param {ElementLayoutNode} tree — root layout node
	 * @returns {boolean} whether the arrangement changed
	 */
	arrange(breakToken, tree) {
		if (!this.#segments) return false;
		const segIndex = this.#segmentForToken(breakToken);
		if (segIndex === this.#currentSegment) return false;

		this.#arrange(segIndex, breakToken);
		tree.setChildren(this.#buildSegmentChildren(segIndex));
		return true;
	}

	/**
	 * Extend the arrangement with the next segment when layout went past the
	 * lookahead without breaking before it. The lookahead is disconnected, so
	 * `fragment` holds no usable geometry for it and has to be laid out again.
	 *
	 * @param {import('../fragmentation/fragment.js').Fragment} fragment - Root
	 *   fragment laid out in the current arrangement
	 * @param {import('../fragmentation/tokens.js').BlockBreakToken|null} breakToken
	 *   Token the fragment resumed from
	 * @param {ElementLayoutNode} tree - Root layout node
	 * @returns {boolean} Whether the arrangement changed
	 */
	extendPastLookahead(fragment, breakToken, tree) {
		const next = this.#segments?.[this.#currentSegment + 1];
		if (!next) return false;
		const lookahead = this.#nodeMap.get(this.#flowElements[next.start]);
		if (fragment.breakToken && !fragment.childFragments.some(({ node }) => node === lookahead)) {
			return false;
		}
		this.#mergeNextSegment(this.#currentSegment);
		this.#arrange(this.#currentSegment, breakToken);
		tree.setChildren(this.#buildSegmentChildren(this.#currentSegment));
		this.#isRearranged = false;
		this.#removeUsedContent();
		this.#settle();
		return true;
	}

	/**
	 * The segment owning the resume point a break token names: the furthest
	 * along of the top-level boxes it mentions. A break-before token on the
	 * next segment's boundary child names that segment; a box left unfinished
	 * behind the frontier does not pull the cursor back.
	 */
	#segmentForToken(breakToken) {
		if (!breakToken) return 0;
		let segIndex = -1;
		for (const token of topLevelTokens(breakToken)) {
			const { node } = token;
			const seg = this.#segmentOf.get(node?.isInlineNode ? node.childNodes[0] : node?.element);
			if (seg !== undefined && seg > segIndex) segIndex = seg;
		}
		return segIndex < 0 ? this.#currentSegment : segIndex;
	}

	#nodeFor(element) {
		let node = this.#nodeMap.get(element);
		if (!node) {
			node = this.#createNode(element);
			this.#nodeMap.set(element, node);
		}
		return node;
	}

	#inlineNodeFor(childNodes) {
		let node = this.#inlineNodes.get(childNodes[0]);
		if (node?.childNodes.length !== childNodes.length) {
			node = new AnonymousBlockBox(this.#measureElement.contentRoot, childNodes);
			node.context = this.context;
			this.#inlineNodes.set(childNodes[0], node);
		}
		return node;
	}

	/**
	 * Build the layout node children array for a segment.
	 * Includes persistent elements, the segment's flow children with each run
	 * of inline content in an anonymous block (CSS2 §9.2.1.1), and a
	 * lookahead boundary child from the next segment (if any).
	 */
	#buildSegmentChildren(segIndex) {
		const children = [];
		const inlineRun = [];
		const endInlineRun = () => {
			if (inlineRun.length > 0) children.push(this.#inlineNodeFor(inlineRun.splice(0)));
		};
		// The break token before this segment names its first element, which
		// therefore keeps a node of its own even when it is inline.
		const boundary = segIndex > 0 ? this.#flowElements[this.#segments[segIndex].start] : null;

		// Build children from the slot's current DOM order — this includes
		// persistent elements and the segment's flow content.
		for (const child of this.#measureElement.contentRoot.childNodes) {
			if (child.nodeType === Node.ELEMENT_NODE) {
				if (SKIP_TAGS.has(child.localName)) continue;
				const isBlock = cascadedGeneratesBlock(child, this.#rules);
				if (isBlock === false) continue;
				if (isBlock === null && SKIP_DISPLAYS.has(getComputedStyle(child).display)) continue;
				if (isBlock || child === boundary || !isInlineContent(child)) {
					endInlineRun();
					children.push(this.#nodeFor(child));
					continue;
				}
				inlineRun.push(child);
			} else if (inlineRun.length > 0 || isInlineContent(child)) {
				inlineRun.push(child);
			}
		}
		endInlineRun();

		// Add lookahead boundary child from next segment (if exists).
		// This node is NOT in the DOM — its breakBefore/page are overrides.
		if (segIndex + 1 < this.#segments.length) {
			const nextStart = this.#segments[segIndex + 1].start;
			const boundaryEl = this.#flowElements[nextStart];
			const boundaryNode = this.#nodeMap.get(boundaryEl);
			children.push(boundaryNode);
		}

		return children;
	}

	createRoot() {
		this.#slot = this.contentRoot;
		const root = this.#createNode(this.#slot);
		const { initialChildren } = this;
		if (initialChildren) root.setChildren(initialChildren);
		return root;
	}

	/**
	 * Get the initial children array for the root node after setup.
	 * Only meaningful when segmented.
	 * @returns {ElementLayoutNode[]|null}
	 */
	get initialChildren() {
		if (!this.#segments) return null;
		return this.#buildSegmentChildren(this.#currentSegment);
	}

	/**
	 * Release measurement, returning all content as a DocumentFragment.
	 * Removes the measurer from the DOM. Idempotent — calling again
	 * returns the already-released content.
	 *
	 * @returns {{ content: DocumentFragment }}
	 */
	release() {
		if (!this.#measureElement) return { content: this.content };
		this.restore();

		const frag = document.createDocumentFragment();
		const slot = this.#measureElement.contentRoot;

		// Segmented content is scattered across the slot and the detached
		// remainder, so reassemble it in the canonical order rather than the
		// slot's; anything measurement added on top follows.
		if (this.#segments) {
			for (const node of this.#nodes) frag.appendChild(node);
		}
		while (slot.firstChild) {
			frag.appendChild(slot.firstChild);
		}

		for (const el of frag.querySelectorAll("[data-one-column]")) el.removeAttribute("data-one-column");
		for (const el of frag.querySelectorAll("[data-column-spanner]")) {
			el.removeAttribute("data-column-spanner");
			removeTypedAttribute(el, "data-spanner-inline-size");
		}

		this.#measureElement.remove();
		this.#measureElement = null;
		this.#unsettled = null;
		this.content = frag;
		this.context.styleCache = null;
		document.fonts?.removeEventListener("loadingdone", this.#onResourceLoad);

		return { content: frag };
	}

	/**
	 * Recreate the measurement container from released content and move
	 * the content back in. Node identity is preserved — existing
	 * ElementLayoutNode wrappers and break tokens remain valid. Segmented
	 * flows restart at the first segment.
	 *
	 * @param {import('../fragmentation/constraint-space.js').ConstraintSpace|null} [constraintSpace]
	 *   inline size to reflow at, when known; null reflows at the contained size
	 * @returns {Element} the content root (slot element)
	 */
	reattach(constraintSpace = null) {
		if (this.#measureElement) return this.#measureElement.contentRoot;

		this.refreshStyleCache();
		const measurer = this.#createMeasurer();
		if (this.#segments) measurer.setupEmpty(this.styles);
		else measurer.injectFragment(this.content, this.styles);
		document.body.appendChild(measurer);
		measurer.applyPrincipalWritingMode(this.context.axes);
		if (constraintSpace) this.#applyConstraintSpace(measurer, constraintSpace);
		this.#measureElement = measurer;

		if (this.#segments) {
			for (const node of this.#inlineNodes.values()) node.parentElement = measurer.contentRoot;
			this.#arrange(0, null);
			this.#settle();
		} else {
			void measurer.offsetHeight;
			this.context.layoutEpoch++;
		}

		return measurer.contentRoot;
	}

	/**
	 * Rebuild `context.styleCache` and `context.pageRules` from the
	 * measurement sheets as they stand, for a caller that knows a rule may
	 * have changed. The source carries no cache while it holds a `<style>` or
	 * `<link>`: those sheets style the measurement tree and the cache cannot
	 * see their rules.
	 *
	 * @returns {void}
	 */
	refreshStyleCache() {
		const embedded = this.sourceNodes.some(
			(node) =>
				node.nodeType === Node.ELEMENT_NODE &&
				(node.matches(EMBEDDED_SHEETS) || node.querySelector(EMBEDDED_SHEETS) !== null),
		);
		this.context.styleCache = embedded ? null : new StyleCache(this.styles);
		this.context.pageRules = hasComputedPage() ? null : collectDeclarations(this.styles, ["page"]);
	}

	/**
	 * Apply all size changes before measuring the pending arrangement. A new
	 * inline size, or a float the break splits or moves, also takes out the
	 * content finished before `breakToken`.
	 *
	 * @param {import('../fragmentation/constraint-space.js').ConstraintSpace} constraintSpace
	 * @param {object} [options]
	 * @param {boolean} [options.skipFlows]
	 * @param {boolean} [options.isChanged] - Whether the content changed since it was measured
	 * @param {import('../fragmentation/tokens.js').BlockBreakToken|null} [options.breakToken]
	 *   Where the next fragment resumes
	 * @param {import('../fragmentation/counter-state.js').CounterSnapshot|null} [options.counters]
	 *   Counter values at that break
	 * @param {import('../fragmentation/fixed-boxes.js').FixedBox[]|null} [options.fixedBoxes]
	 *   The boxes that later pages repeat, which stay in the measurement
	 * @returns {void}
	 */
	applyConstraintSpace(constraintSpace, { skipFlows = false, isChanged = false, breakToken = null, counters = null, fixedBoxes = null } = {}) {
		if (!this.#measureElement) return;
		const point = breakToken ? { breakToken, counters, fixedBoxes } : null;
		const isResized = this.#applyConstraintSpace(this.#measureElement, constraintSpace, { skipFlows });
		const isResumed = isResized || isChanged || breakToken?.followsRemovedFloat || hasFloat(breakToken);
		if (isResumed && breakToken) this.#hasResumed = true;
		if (isResumed || (this.#isRearranged && this.#hasResumed)) this.#resumePoint = point;
		else if (!this.#isStale) return void this.#settle();
		this.#isRearranged = false;
		this.#isStale = false;
		if (this.#resumePoint) {
			this.#removeUsedContent();
			this.context.layoutEpoch++;
		} else if (isChanged) {
			this.context.layoutEpoch++;
		}
		this.#settle();
	}

	/**
	 * Bring the measured content up to the resume point: take out the content
	 * finished before it, so the text it resumes starts at the token's offset.
	 * Until the inline size changes that offset is a measured line start, and
	 * the lines after it are right as they are. Reads finish before DOM writes;
	 * the caller settles layout.
	 */
	#removeUsedContent() {
		this.#isStale = false;
		if (!this.#resumePoint) return;
		this.#unmarkResumed();
		const { breakToken, counters, fixedBoxes } = this.#resumePoint;
		const { boxes, finished, texts, shifts, whole } = usedContent(breakToken);
		// Cache author margins and counter directives before any measurement DOM writes.
		for (const { node } of shifts) void node.marginBlockStart;
		// A box with all of its content counts it again.
		const before = counters?.starts.get(whole) ?? counters;
		const counterEntries = resumedCounters(boxes, finished, before);

		const repeated = new Set(fixedBoxes?.map(({ source }) => source));
		for (const node of finished) {
			const isKept = node.nodeType === Node.ELEMENT_NODE &&
				(isPersistent(node) || repeated.has(node) || node.matches(EMBEDDED_SHEETS) || node.querySelector(EMBEDDED_SHEETS) !== null);
			if (!isKept) this.#removed.push(removeNode(node));
		}
		for (const { node, textOffset } of texts) {
			const restore = node.removeBefore(textOffset);
			if (restore) this.#removed.push(restore);
		}
		for (const { node, token } of boxes) node.element.setAttribute("data-resumed", splitValue(token));
		this.#resumedElements = boxes.map(({ node }) => node.element);
		for (const { node, margin } of shifts) {
			setTypedAttribute(node.element, "data-measure-margin", margin);
			this.#shiftedElements.push(node.element);
		}
		for (const [{ node, child }, values] of counterEntries) {
			const marker = document.createElement(values.listItem === null ? "used-content" : "li");
			marker.setAttribute("data-counter-marker", "");
			if (values.listItem !== null) marker.value = values.listItem;
			marker.style.cssText = `position: absolute !important; counter-increment: none !important; counter-set: ${values.counters || "none"} !important`;
			// A box with no child left to resume has all of its content above the marker.
			const next = child?.isInlineNode ? child.childNodes.find((entry) => entry.isConnected) : child?.element;
			node.element.insertBefore(marker, next?.parentNode === node.element ? next : null);
			this.#counterMarkers.push(marker);
		}
	}

	/**
	 * Take floats out of the way of the text. A handler is asked about its float
	 * again, so each one keeps its box.
	 *
	 * @param {LayoutNode[]} floats
	 * @returns {void}
	 */
	hideFloats(floats) {
		const { contentRoot } = this.#measureElement;
		const entries = [];
		for (const { element, marginBlockStart, blockSize } of floats) {
			if (this.#hiddenFloats.includes(element)) continue;
			entries.push({ element, offset: -(marginBlockStart + blockSize) });
		}
		for (const { element, offset } of entries) {
			this.#hiddenFloats.push(element);
			setTypedAttribute(element, "data-measure-hidden", offset);
		}
		contentRoot.setAttribute("data-hides-floats", "");
		this.context.layoutEpoch++;
	}

	showFloats() {
		if (this.#hiddenFloats.length === 0) return;
		for (const element of this.#hiddenFloats) removeTypedAttribute(element, "data-measure-hidden");
		this.#measureElement?.contentRoot.removeAttribute("data-hides-floats");
		this.#hiddenFloats = [];
		this.context.layoutEpoch++;
	}

	#unmarkResumed() {
		for (const element of this.#shiftedElements) {
			removeTypedAttribute(element, "data-measure-margin");
		}
		for (const element of this.#resumedElements) {
			element.removeAttribute("data-resumed");
		}
		for (const marker of this.#counterMarkers) marker.remove();
		this.#shiftedElements = [];
		this.#resumedElements = [];
		this.#counterMarkers = [];
	}

	/** Put back the content taken out as finished. */
	restore() {
		this.showFloats();
		this.#unmarkResumed();
		while (this.#removed.length > 0) this.#removed.pop()();
		this.#isStale = true;
	}

	/**
	 * The break the measured content was last brought up to, or null while it
	 * holds everything.
	 */
	get resumePoint() {
		return this.#resumePoint;
	}

	/**
	 * Bring the measured content back to an earlier break, for layout to start
	 * over from there with the lines it had.
	 *
	 * @param {{ breakToken: import('../fragmentation/tokens.js').BlockBreakToken|null, counters: object|null }|null} point
	 *   `resumePoint` of the earlier layout
	 * @returns {void}
	 */
	rewind(point) {
		this.restore();
		this.#resumePoint = point;
		if (!point) this.#hasResumed = false;
		this.#isRearranged = false;
	}

	/**
	 * Read the principal writing mode off the slot, the body stand-in, and
	 * hand it to the host and the flow context. It reads no geometry, so it
	 * forces no layout before the setup reflow, but it does force a style
	 * recalc.
	 */
	#readPrincipalWritingMode(measurer) {
		if (this.#inheritWritingMode) measurer.inheritPrincipalWritingMode();
		const { writingMode, direction } = getComputedStyle(measurer.contentRoot);
		this.context.axes = flowAxes(writingMode, direction);
		measurer.applyPrincipalWritingMode(this.context.axes);
	}

	#applyConstraintSpace(measurer, constraintSpace, { skipFlows = false } = {}) {
		const isResized = measurer.applyConstraintSpace(constraintSpace);
		if (isResized) {
			// Container queries can change computed values as well as geometry.
			this.context.styleEpoch++;
			this.context.layoutEpoch++;
		}
		if (!skipFlows) {
			for (const flow of this.#handlers.getFlows()) {
				flow.prepareFragmentainer({ constraintSpace, constraints: null });
			}
		}
		return isResized;
	}

	/** @returns {boolean} Whether a materialized pseudo can hold content only its own pseudo resolves. */
	get hasLiveContent() {
		return this.#internalPasses.hasLiveContent;
	}

	/**
	 * Undo the source changes of the internal passes, once the handlers have
	 * restored theirs.
	 *
	 * @param {{ content: DocumentFragment|Element }} input
	 * @returns {void}
	 */
	restoreContent(input) {
		this.#internalPasses.restoreContent(input);
	}

	/**
	 * Release resources held by internal passes.
	 *
	 * @returns {void}
	 */
	destroy() {
		this.#internalPasses.destroy();
	}

	/**
	 * Top-level source nodes in document order, wherever measurement holds
	 * them: the released fragment, the canonical segment order, or the slot.
	 *
	 * @returns {Node[]}
	 */
	get sourceNodes() {
		if (!this.#measureElement) return [...this.content.childNodes];
		if (this.#segments) return [...this.#nodes];
		return [...this.#measureElement.contentRoot.childNodes];
	}

	/**
	 * Index the source in document order as `context.sourceOrder`, and find its
	 * fixed boxes.
	 *
	 * @returns {void}
	 */
	indexSource() {
		this.restore();
		this.#nodes = this.#nodes?.filter((node) => !this.#isTakenOut(node)) ?? null;
		const { sourceNodes } = this;
		this.context.sourceOrder = new SourceOrder(sourceNodes);
		this.#rules = collectDeclarations(this.styles, ["position", "display"]);
		for (const node of sourceNodes) if (!node.parentNode) this.content.append(node);
		const ancestors = copyAncestors(this.content);
		this.#fixedElements = findFixedElements(sourceNodes, this.#rules);
		while (ancestors.firstChild) this.content.append(ancestors.firstChild);
	}

	get fixedElements() {
		// The cascade reads neither a `<style>` in the source nor the real medium.
		this.#fixedElements = this.#fixedElements.filter((el) =>
			this.contentRoot.contains(el)
				? getComputedStyle(el).position === "fixed" &&
					!isHidden(el, this.contentRoot, (box) => getComputedStyle(box).display)
				: !this.#isTakenOut(el),
		);
		return this.#fixedElements;
	}

	// Measurement never detaches these, so the author or a handler did.
	#isTakenOut(node) {
		return !node.parentNode && this.#persistent.includes(node);
	}

	/** The current measurement container's content root (slot element). */
	get contentRoot() {
		return this.#measureElement?.contentRoot ?? null;
	}

	/** Content styles for rendering. */
	getContentStyles() {
		return this.#contentStyles;
	}

	getPseudoSheet() {
		return null;
	}

	getPreparedContent(roots) {
		const pseudos = roots.flatMap((root) => [...root.querySelectorAll("frag-pseudo")]).map((element) => {
			const host = element.parentElement;
			return { element, host, resolved: host.getAttribute(`data-frag-resolved-${element.dataset.pseudo}`) };
		});
		const refs = new Map();
		for (const element of roots.flatMap((root) => [root, ...root.querySelectorAll("[data-ref]:not(frag-pseudo)")])) {
			if (element.hasAttribute?.("data-ref")) refs.set(element, element.getAttribute("data-ref"));
		}
		return { pseudos, refs };
	}

	// The slot is the box of a body that composes one, and is not in the content.
	isGenerated(node) {
		return node === this.#slot || node === this.contentRoot;
	}

	/** Whether segmented mode is active. */
	get isSegmented() {
		return this.#segments !== null && this.#segments.length > 1;
	}

	/**
	 * The segment the fragment resuming from `breakToken` is measured in; 0
	 * when the content is not segmented. A null token keeps the current one.
	 *
	 * @param {import('../fragmentation/tokens.js').BlockBreakToken|null} breakToken
	 * @returns {number}
	 */
	segmentFor(breakToken) {
		if (!this.#segments) return 0;
		return breakToken ? this.#segmentForToken(breakToken) : this.#currentSegment;
	}

	/** Whether a measurement element is currently live. */
	get isActive() {
		return this.#measureElement !== null;
	}

	#createMeasurer() {
		const measurer = document.createElement("content-measure");
		// Load and error neither bubble nor leave the shadow tree, so they are
		// caught in the capture phase on the shadow root.
		measurer.shadowRoot.addEventListener("load", this.#onResourceLoad, true);
		measurer.shadowRoot.addEventListener("error", this.#onResourceLoad, true);
		document.fonts?.addEventListener("loadingdone", this.#onResourceLoad);
		return measurer;
	}
}
