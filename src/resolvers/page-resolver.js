import { edgePage, propagatedBreakBefore } from "../layout/break-propagation.js";
import { ConstraintSpace, FRAGMENTATION_PAGE } from "../fragmentation/constraint-space.js";
import { BREAK_TOKEN_INLINE } from "../fragmentation/tokens.js";
import { resolveFontSize, toPx } from "../styles/css-values.js";
import { createLayer, sublayer } from "../styles/rule-cascade.js";
import { cascadedValue } from "../styles/css-wide-keywords.js";
import { parseAnPlusB, matchesAnPlusB } from "../styles/an-plus-b.js";
import { HORIZONTAL_AXES } from "../layout/flow-axes.js";

/** @import { BlockBreakToken, BreakToken } from "../fragmentation/tokens.js" */
/** @import { FlowAxes } from "../layout/flow-axes.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

// CSS Paged Media Level 3 §7.1: named page sizes in CSS pixels at 96 DPI.
export const NAMED_SIZES = {
	A5: { width: toPx("148mm"), height: toPx("210mm") },
	A4: { width: toPx("210mm"), height: toPx("297mm") },
	A3: { width: toPx("297mm"), height: toPx("420mm") },
	B5: { width: toPx("176mm"), height: toPx("250mm") },
	B4: { width: toPx("250mm"), height: toPx("353mm") },
	"JIS-B5": { width: toPx("182mm"), height: toPx("257mm") },
	"JIS-B4": { width: toPx("257mm"), height: toPx("364mm") },
	LETTER: { width: 816, height: 1056 },
	LEGAL: { width: 816, height: 1344 },
	LEDGER: { width: 1056, height: 1632 },
};

const MARGIN_SIDES = ["top", "right", "bottom", "left"];
/** Logical sides, and the `FlowAxes` property that names each physically. */
const LOGICAL_SIDES = {
	"block-start": "blockStartSide",
	"block-end": "blockEndSide",
	"inline-start": "inlineStartSide",
	"inline-end": "inlineEndSide",
};
const PAGE_SIDES = [...MARGIN_SIDES, ...Object.keys(LOGICAL_SIDES)];
const BORDER_WIDTH_KEYWORDS = {
	thin: 1,
	medium: 3,
	thick: 5,
};

/**
 * Structured form of a single `@page` at-rule. Margins, padding and borders
 * may also be given by logical side (`block-start`, `inline-end`, …).
 *
 * @returns {PageRule} Structured page rule
 */
export class PageRule {
	/**
	 * @param {object} [options]
	 * @param {string|null} [options.name] - Named page type ('chapter', 'cover'), or null for universal
	 * @param {string[]} [options.pseudo] - Page pseudo-classes: 'first', 'left', 'right', 'blank'
	 * @param {{a: number, b: number}|null} [options.nth] - `:nth(An+B)` coefficients, or null
	 * @param {string|null} [options.size] - CSS size value ("A4", "210mm 297mm", ...), or null
	 * @param {{top: string|null, right: string|null, bottom: string|null, left: string|null}|null} [options.margin] - CSS lengths, or null
	 * @param {{top: string|null, right: string|null, bottom: string|null, left: string|null}|null} [options.padding] - CSS lengths, or null
	 * @param {Record<string, {width: string|null, style: string|null, color: string|null}>|null} [options.border] - Per-side border declarations, or null
	 * @param {string[]} [options.order] - Longhand names in the order they are declared. The later
	 *   of a physical and a logical name sets the edge both stand for.
	 * @param {string|null} [options.fontSize] - CSS font-size value, or null when absent
	 * @param {string|null} [options.pageOrientation] - 'rotate-left', 'rotate-right', or null
	 * @param {string|null} [options.counterReset] - CSS counter-reset value, or null when absent
	 * @param {string|null} [options.counterIncrement] - CSS counter-increment value, or null when absent
	 * @param {Record<string, boolean>} [options.important] - Longhands declared `!important`
	 * @param {unknown} [options.layer] - Identity of the cascade layer the rule sits in
	 * @param {number|number[]|null} [options.layerOrder] - Position of the layer in the layer order
	 */
	constructor({
		name,
		pseudo,
		nth,
		size,
		margin,
		padding,
		border,
		order = [],
		fontSize,
		pageOrientation,
		counterReset,
		counterIncrement,
		important = {},
		layer = null,
		layerOrder = null,
	} = {}) {
		this.name = name || null;
		this.pseudo = pseudo ?? [];
		this.nth = nth ?? null;
		this.size = size ?? null;
		this.margin = margin ?? null;
		this.padding = padding ?? null;
		this.border = border ?? null;
		this.order = order;
		this.fontSize = fontSize ?? null;
		this.pageOrientation = pageOrientation ?? null;
		this.counterReset = counterReset ?? null;
		this.counterIncrement = counterIncrement ?? null;
		this.important = important;
		this.layer = layer;
		this.layerOrder = layerOrder;
	}

	/**
	 * CSS Paged Media §4.4 specificity as [f, g, h]:
	 *   f — 1 if a page type name is present, else 0
	 *   g — count of :first / :blank / :nth pseudo-classes
	 *   h — count of :left / :right pseudo-classes
	 * @returns {[number, number, number]}
	 */
	get specificity() {
		let g = 0;
		let h = 0;
		for (const pc of this.pseudo) {
			if (pc === "first" || pc === "blank") g++;
			else if (pc === "left" || pc === "right") h++;
		}
		if (this.nth) g++;
		return [this.name ? 1 : 0, g, h];
	}

	/**
	 * Lexicographic specificity comparison.
	 * @param {PageRule} other
	 * @returns {number} negative if this < other, 0 if equal, positive if this > other
	 */
	compareSpecificity(other) {
		const a = this.specificity;
		const b = other.specificity;
		return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
	}
}

/**
 * Resolved page dimensions for one page — the fragmentainer definition.
 *
 * @returns {PageConstraints} Resolved page constraint record
 */
export class PageConstraints {
	/**
	 * @param {object} opts
	 * @param {number} opts.pageIndex - Zero-based page index.
	 * @param {string|null} opts.namedPage - CSS `page` name, or null for an unnamed page.
	 * @param {{ width: number, height: number, inlineSize: number, blockSize: number }} opts.pageBoxSize -
	 *   Full page dimensions, physical and in the principal writing mode's axes
	 * @param {{ top: number, right: number, bottom: number, left: number }} opts.margins
	 * @param {{ top: number, right: number, bottom: number, left: number }} opts.padding
	 * @param {{ top: number, right: number, bottom: number, left: number }} opts.borderWidths
	 * @param {{ inlineSize: number, blockSize: number }} opts.contentArea - Page box less margins, borders and padding, in CSS pixels.
	 * @param {boolean} opts.isFirst
	 * @param {boolean} opts.isVerso - Even page in the progression (index parity), whichever physical side it falls on.
	 * @param {boolean} opts.isRecto - Odd page in the progression; the first page is recto.
	 * @param {boolean} [opts.isLeft] - Physical left page, which `:left` matches; defaults to `isVerso`.
	 * @param {boolean} [opts.isRight] - Physical right page, which `:right` matches; defaults to `isRecto`.
	 * @param {boolean} [opts.isBlank=false] - Blank page inserted for a side-specific break.
	 * @param {PageRule[]} [opts.matchedRules] - The `@page` rules that matched this page
	 * @param {number[]} [opts.matchedRuleIndices] - Positions of the matches in stylesheet order
	 * @param {string|null} [opts.counterReset] - Resolved page-context counter reset
	 * @param {string|null} [opts.counterIncrement] - Resolved page-context counter increment
	 */
	constructor({
		pageIndex,
		namedPage,
		pageBoxSize,
		margins,
		padding,
		borderWidths,
		contentArea,
		isFirst,
		isVerso,
		isRecto,
		isLeft = isVerso,
		isRight = isRecto,
		isBlank = false,
		matchedRules = [],
		matchedRuleIndices,
		counterReset = null,
		counterIncrement = null,
	}) {
		this.pageIndex = pageIndex;
		this.namedPage = namedPage;
		this.pageBoxSize = pageBoxSize;
		this.margins = margins;
		this.padding = padding;
		this.borderWidths = borderWidths;
		this.contentArea = contentArea;
		this.isFirst = isFirst;
		this.isVerso = isVerso;
		this.isRecto = isRecto;
		this.isLeft = isLeft;
		this.isRight = isRight;
		this.isBlank = isBlank;
		this.matchedRules = matchedRules;
		this.matchedRuleIndices = matchedRuleIndices;
		this.counterReset = counterReset;
		this.counterIncrement = counterIncrement;
	}

	/** Build a ConstraintSpace for layout from these page constraints. */
	toConstraintSpace() {
		return new ConstraintSpace({
			availableInlineSize: this.contentArea.inlineSize,
			availableBlockSize: this.contentArea.blockSize,
			fragmentainerBlockSize: this.contentArea.blockSize,
			blockOffsetInFragmentainer: 0,
			blockFragmentationType: FRAGMENTATION_PAGE,
		});
	}
}

/**
 * Resolves page dimensions from matching `@page` rules. Sizes, margins,
 * padding and border widths are in CSS pixels.
 *
 * @returns {PageResolver} Page constraint resolver
 */
export class PageResolver {
	/** @type {Map<string, object>} Page box by root font size and matched rule indices. */
	#boxes = new Map();
	/** @type {PageRule[]|null} The rule list `#boxes` was resolved from. */
	#boxRules = null;
	/** @type {object|null} The fallback size `#boxes` was resolved with. */
	#boxSize = null;
	/** @type {FlowAxes|null} The axes `#boxes` was resolved with. */
	#boxAxes = null;
	/** @type {FlowAxes|null} The root axes `#boxes` was resolved with. */
	#boxRootAxes = null;

	/**
	 * Axes of the principal writing mode (CSS Writing Modes 4 §8), which set
	 * the page progression and map the physical page box onto the logical
	 * content area. The flow assigns them once measurement has read the root.
	 *
	 * @type {FlowAxes}
	 */
	axes = HORIZONTAL_AXES;

	/**
	 * Axes of the root element's own writing mode, which map the logical
	 * properties of `@page` rules. The page context inherits from the root
	 * element, whose computed values body does not change.
	 *
	 * @type {FlowAxes}
	 */
	rootAxes = HORIZONTAL_AXES;

	/**
	 * Font size of the root element in CSS pixels, which the page context
	 * inherits.
	 *
	 * @type {number}
	 */
	rootFontSize = 16;

	/**
	 * @param {(PageRule | object)[]} rules - `@page` rules in document order.
	 *   Plain objects are passed to the `PageRule` constructor.
	 * @param {{ width: number, height: number }} [size] - Fallback size (default: US Letter)
	 */
	constructor(rules, size = NAMED_SIZES.LETTER) {
		this.pageRules = rules.map((r) => (r instanceof PageRule ? r : new PageRule(r)));
		this.size = size;
	}

	/**
	 * Create a resolver by collecting `@page` rules from document.styleSheets.
	 *
	 * @param {{ width: number, height: number }} [size] - Fallback size (default: US Letter)
	 * @returns {PageResolver}
	 */
	static fromDocument(size) {
		const sheets =
			typeof document !== "undefined" && document.styleSheets ? [...document.styleSheets] : [];
		return PageResolver.fromStyleSheets(sheets, size);
	}

	/**
	 * Create a resolver by collecting `@page` rules from an array of CSSStyleSheets.
	 * Cross-origin sheets whose `cssRules` throw are silently skipped.
	 *
	 * @param {CSSStyleSheet[]} sheets - Stylesheets to scan for `@page` rules
	 * @param {{ width: number, height: number }} [size] - Fallback size (default: US Letter)
	 * @returns {PageResolver}
	 */
	static fromStyleSheets(sheets, size) {
		const rules = [];
		const unlayered = createLayer();
		for (const sheet of sheets) {
			let cssRules;
			try {
				cssRules = sheet.cssRules;
			} catch {
				// Cross-origin stylesheet: CSSOM rules are not readable.
				continue;
			}
			collectPageRules(cssRules, rules, unlayered);
		}
		return new PageResolver(rules, size);
	}

	/**
	 * Resolve the constraint space for a specific page.
	 *
	 * @param {number} pageIndex - Zero-based page number
	 * @param {LayoutNode|null} rootNode - Root layout node (for named page resolution)
	 * @param {BreakToken|null} breakToken - Current break token
	 * @param {boolean} [isBlank] - Whether this is an inserted blank page
	 * @returns {PageConstraints}
	 */
	resolve(pageIndex, rootNode, breakToken, isBlank = false) {
		const namedPage = rootNode ? resolveNamedPageForBreakToken(rootNode, breakToken) : null;
		const matchingRules = this.matchRules(pageIndex, namedPage, isBlank);
		// The page box depends only on which rules matched; pages share it.
		if (
			this.#boxRules !== this.pageRules ||
			this.#boxSize !== this.size ||
			this.#boxAxes !== this.axes ||
			this.#boxRootAxes !== this.rootAxes
		) {
			this.#boxRules = this.pageRules;
			this.#boxSize = this.size;
			this.#boxAxes = this.axes;
			this.#boxRootAxes = this.rootAxes;
			this.#boxes.clear();
		}
		const matchedRuleIndices = matchingRules.map((rule) => this.pageRules.indexOf(rule));
		const key = [this.rootFontSize, ...matchedRuleIndices].join(",");
		let box = this.#boxes.get(key);
		if (!box) {
			box = this.#resolveBox(matchingRules);
			this.#boxes.set(key, box);
		}
		const verso = this.isVerso(pageIndex);
		const left = this.isLeftPage(pageIndex);
		return new PageConstraints({
			pageIndex,
			namedPage,
			pageBoxSize: { ...box.pageBoxSize },
			margins: { ...box.margins },
			padding: { ...box.padding },
			borderWidths: { ...box.borderWidths },
			contentArea: { ...box.contentArea },
			isFirst: pageIndex === 0,
			isVerso: verso,
			isRecto: !verso,
			isLeft: left,
			isRight: !left,
			isBlank,
			matchedRules: matchingRules,
			matchedRuleIndices,
			counterReset: box.counterReset,
			counterIncrement: box.counterIncrement,
		});
	}

	/**
	 * Cascade the matched rules into a page box.
	 *
	 * @param {PageRule[]} matchingRules
	 * @returns {object}
	 */
	#resolveBox(matchingRules) {
		const resolved = this.cascadeRules(matchingRules);
		// CSS Values 4 §6.1.1 has rem refer to the root element, but Chromium
		// resolves it against the page context's font, like em.
		const fontSize = resolveFontSize(resolved.fontSize, this.rootFontSize) ?? this.rootFontSize;
		const pageSize = this.resolveSize(resolved.size, fontSize);
		const orientedSize = this.applyOrientation(pageSize, resolved.pageOrientation);
		const margins = this.resolveMargins(resolved.margin, orientedSize, fontSize);
		const padding = this.resolvePadding(resolved.padding, orientedSize, fontSize);
		const borderWidths = this.resolveBorderWidths(resolved.border, fontSize);
		const contentBox = {
			// Added up first, as rounding could otherwise make left and right pages
			// with mirrored margins differ in width.
			width: Math.max(
				0,
				orientedSize.width -
					(margins.left + margins.right) -
					borderWidths.left -
					borderWidths.right -
					padding.left -
					padding.right,
			),
			height: Math.max(
				0,
				orientedSize.height -
					margins.top -
					margins.bottom -
					borderWidths.top -
					borderWidths.bottom -
					padding.top -
					padding.bottom,
			),
		};
		const contentArea = {
			inlineSize: this.axes.inlineSize(contentBox),
			blockSize: this.axes.blockSize(contentBox),
		};

		return {
			pageBoxSize: {
				...orientedSize,
				inlineSize: this.axes.inlineSize(orientedSize),
				blockSize: this.axes.blockSize(orientedSize),
			},
			margins,
			padding,
			borderWidths,
			contentArea,
			counterReset: resolved.counterReset,
			counterIncrement: resolved.counterIncrement,
		};
	}

	/**
	 * Match `@page` rules applicable to this page context.
	 * A rule must match the page name and every pseudo-class in its selector.
	 *
	 * @param {number} pageIndex - Zero-based. `:nth()` counts from one.
	 * @param {string|null} namedPage - CSS `page` name, or null for an unnamed page.
	 * @param {boolean} [isBlank=false] - Enables matching `:blank`.
	 * @returns {PageRule[]} Matching rules in document order.
	 */
	matchRules(pageIndex, namedPage, isBlank = false) {
		return this.pageRules.filter((rule) => {
			if (rule.name && rule.name !== namedPage) return false;

			for (const pc of rule.pseudo) {
				if (pc === "first" && pageIndex !== 0) return false;
				if (pc === "left" && !this.isLeftPage(pageIndex)) return false;
				if (pc === "right" && this.isLeftPage(pageIndex)) return false;
				if (pc === "blank" && !isBlank) return false;
			}

			if (rule.nth && !matchesAnPlusB(pageIndex + 1, rule.nth)) return false;

			return true;
		});
	}

	/**
	 * Cascade each property by importance, layer, page specificity
	 * (CSS Paged Media §4.4) and source order.
	 *
	 * @param {PageRule[]} matchingRules - Rules in document order.
	 */
	cascadeRules(matchingRules) {
		const result = {
			size: null,
			margin: null,
			padding: null,
			border: null,
			fontSize: null,
			pageOrientation: null,
			counterReset: null,
			counterIncrement: null,
		};

		const resolve = (read) => {
			const candidates = matchingRules.map((rule, index) => ({ rule, index, ...read(rule) }))
				.filter(({ value }) => value != null)
				.sort((a, b) => {
					if (a.isImportant !== b.isImportant) return Number(b.isImportant) - Number(a.isImportant);
					const layersA = Array.isArray(a.rule.layerOrder) ? a.rule.layerOrder : [a.rule.layerOrder ?? Infinity];
					const layersB = Array.isArray(b.rule.layerOrder) ? b.rule.layerOrder : [b.rule.layerOrder ?? Infinity];
					for (let index = 0; index < Math.max(layersA.length, layersB.length); index++) {
						const layerA = layersA[index] ?? Infinity;
						const layerB = layersB[index] ?? Infinity;
						if (layerA !== layerB) return a.isImportant ? layerA - layerB : layerB - layerA;
					}
					return b.rule.compareSpecificity(a.rule) || b.index - a.index;
				});
			// Of the properties read here only font-size inherits, and no UA rule
			// sets them, so each CSS-wide keyword but `revert-layer` leaves the
			// property unset. An unset font-size is the root element's.
			// Inherit: the page context's parent is the root element, which is
			// not read; it resolves as the initial value too.
			return cascadedValue(
				candidates.reverse().map(({ rule, value }) => ({ value, layer: rule.layer })),
				{ initial: null },
			);
		};
		for (const [field, property] of [["size", "size"], ["fontSize", "font-size"],
			["pageOrientation", "page-orientation"], ["counterReset", "counter-reset"], ["counterIncrement", "counter-increment"]]) {
			result[field] = resolve((rule) => ({ value: rule[field], isImportant: !!rule.important[property] }));
		}
		for (const property of ["margin", "padding"]) {
			const edges = Object.fromEntries(MARGIN_SIDES.map((side) => [side,
				resolve((rule) => this.#declaredEdge(rule, property, side)),
			]));
			if (Object.values(edges).some((value) => value != null)) result[property] = edges;
		}
		const border = {};
		for (const side of MARGIN_SIDES) {
			border[side] = Object.fromEntries(["width", "style", "color"].map((field) => [field,
				resolve((rule) => this.#declaredEdge(rule, "border", side, field)),
			]));
		}
		if (Object.values(border).some((edge) => Object.values(edge).some((value) => value != null))) {
			result.border = border;
		}

		return result;
	}

	/**
	 * The value a rule gives a physical side, by its own name or a logical one.
	 *
	 * @param {PageRule} rule
	 * @param {"margin"|"padding"|"border"} property
	 * @param {"top"|"right"|"bottom"|"left"} side
	 * @param {"width"|"style"|"color"} [field] - The part of a border to read
	 * @returns {{ value: string, isImportant: boolean }|null}
	 */
	#declaredEdge(rule, property, side, field) {
		let winner = null;
		let last = -1;
		for (const [name, edge] of Object.entries(rule[property] ?? {})) {
			if ((this.rootAxes[LOGICAL_SIDES[name]] ?? name) !== side) continue;
			const value = field ? edge?.[field] : edge;
			if (value == null) continue;
			const longhand = field ? `border-${name}-${field}` : `${property}-${name}`;
			const isImportant = !!rule.important[longhand];
			const position = rule.order.indexOf(longhand);
			if (winner && (isImportant - winner.isImportant || position - last) < 0) continue;
			winner = { value, isImportant };
			last = position;
		}
		return winner;
	}

	/**
	 * Resolve a CSS `size` string to physical dimensions in CSS pixels.
	 * @param {string|null} sizeValue
	 * @param {number} [fontSize] - Base for em and rem
	 * @returns {{ width: number, height: number }}
	 */
	resolveSize(sizeValue, fontSize = this.rootFontSize) {
		if (!sizeValue || sizeValue === "auto") return { ...this.size };

		const parts = sizeValue.toLowerCase().split(/\s+/);
		const name = parts.find((p) => NAMED_SIZES[p.toUpperCase()]);
		const orientation = parts.find((p) => p === "landscape" || p === "portrait");

		let width, height;
		if (name) {
			const size = NAMED_SIZES[name.toUpperCase()];
			width = orientation === "landscape" ? size.height : size.width;
			height = orientation === "landscape" ? size.width : size.height;
		} else if (orientation === "landscape") {
			width = this.size.height;
			height = this.size.width;
		} else if (orientation === "portrait") {
			return { ...this.size };
		} else {
			const px = parts.map((s) => toPx(s, { rootFontSize: fontSize })).filter((v) => v !== null);
			width = px[0] ?? this.size.width;
			height = px[1] ?? px[0] ?? this.size.height;
		}

		return { width, height };
	}

	/**
	 * Apply page-orientation by swapping dimensions.
	 * @param {{ width: number, height: number }} size
	 * @param {string|null} orientation
	 * @returns {{ width: number, height: number }}
	 */
	applyOrientation(size, orientation) {
		if (orientation === "rotate-left" || orientation === "rotate-right") {
			return { width: size.height, height: size.width };
		}
		return size;
	}

	/**
	 * Resolve CSS margin strings to pixel values.
	 * CSS Paged Media §6: horizontal percentages use the page width; vertical
	 * percentages use the page height.
	 *
	 * @param {PageRule["margin"]} marginDecl
	 * @param {{width: number, height: number}} pageSize
	 * @param {number} [fontSize] - Base for em and rem
	 * @returns {{top: number, right: number, bottom: number, left: number}}
	 */
	resolveMargins(marginDecl, pageSize, fontSize = this.rootFontSize) {
		const margins = {};
		for (const side of MARGIN_SIDES) {
			const raw = marginDecl?.[side];
			if (raw) {
				const percentBase = side === "left" || side === "right"
					? pageSize?.width ?? null
					: pageSize?.height ?? null;
				margins[side] = toPx(String(raw).trim(), { rootFontSize: fontSize, percentBase }) ?? 0;
			} else {
				margins[side] = 0;
			}
		}
		return margins;
	}

	/**
	 * Resolve page padding.
	 * CSS Paged Media §6: horizontal percentages use the page width; vertical
	 * percentages use the page height.
	 *
	 * @param {PageRule["padding"]} paddingDecl
	 * @param {{width: number, height: number}} pageSize
	 * @param {number} [fontSize] - Base for em and rem
	 * @returns {{top: number, right: number, bottom: number, left: number}}
	 */
	resolvePadding(paddingDecl, pageSize, fontSize = this.rootFontSize) {
		const padding = {};
		for (const side of MARGIN_SIDES) {
			const raw = paddingDecl?.[side];
			const percentBase = side === "left" || side === "right"
				? pageSize?.width ?? null
				: pageSize?.height ?? null;
			padding[side] = raw
				? Math.max(0, toPx(String(raw).trim(), { rootFontSize: fontSize, percentBase }) ?? 0)
				: 0;
		}
		return padding;
	}

	/**
	 * Resolve the used border widths after border-style suppression.
	 * @param {PageRule["border"]} borderDecl
	 * @param {number} [fontSize] - Base for em and rem
	 */
	resolveBorderWidths(borderDecl, fontSize = this.rootFontSize) {
		const widths = {};
		for (const side of MARGIN_SIDES) {
			const declared = borderDecl?.[side];
			const style = declared?.style ?? "none";
			if (style === "none" || style === "hidden") {
				widths[side] = 0;
				continue;
			}

			const raw = declared?.width ?? "medium";
			const keyword = BORDER_WIDTH_KEYWORDS[String(raw).trim().toLowerCase()];
			widths[side] = Math.max(
				0,
				Math.round(keyword ?? toPx(String(raw).trim(), { rootFontSize: fontSize }) ?? 0),
			);
		}
		return widths;
	}

	/**
	 * Whether the page is verso: the second of each spread in progression
	 * order. Page 0 is recto.
	 *
	 * @param {number} pageIndex
	 * @returns {boolean}
	 */
	isVerso(pageIndex) {
		return pageIndex % 2 === 1;
	}

	/**
	 * Inverse of isVerso.
	 *
	 * @param {number} pageIndex
	 * @returns {boolean}
	 */
	isRecto(pageIndex) {
		return !this.isVerso(pageIndex);
	}

	/**
	 * Direction pages advance in. CSS Page 3 §3.3: right-to-left when the
	 * root is horizontal-tb with an rtl base direction or its block flow
	 * runs right to left (vertical-rl, sideways-rl).
	 *
	 * @returns {"ltr"|"rtl"}
	 */
	get pageProgression() {
		const { blockFlow, direction } = this.axes;
		if (blockFlow === "rl") return "rtl";
		if (blockFlow === "tb" && direction === "rtl") return "rtl";
		return "ltr";
	}

	/**
	 * Whether the page falls on the physical left of its spread, which
	 * `:left` and `break-*: left` name: verso in a left-to-right progression,
	 * recto in a right-to-left one.
	 *
	 * @param {number} pageIndex
	 * @returns {boolean}
	 */
	isLeftPage(pageIndex) {
		return this.pageProgression === "rtl" ? this.isRecto(pageIndex) : this.isVerso(pageIndex);
	}

	/**
	 * Inverse of isLeftPage.
	 *
	 * @param {number} pageIndex
	 * @returns {boolean}
	 */
	isRightPage(pageIndex) {
		return !this.isLeftPage(pageIndex);
	}
}

/**
 * Parse @page rules from CSS text strings using the browser's CSSOM.
 *
 * @param {Iterable<string>} cssTexts - CSS source strings to parse
 * @returns {PageRule[]}
 */
export function parsePageRulesFromCSS(cssTexts) {
	const rules = [];
	const unlayered = createLayer();
	for (const text of cssTexts) {
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(text);
		collectPageRules(sheet.cssRules, rules, unlayered);
	}
	return rules;
}

/**
 * Recursively collect PageRules from a CSSRuleList, descending into
 * grouping rules like @layer, @supports, @media.
 *
 * @param {CSSRuleList} cssRules
 * @param {PageRule[]} [out] - accumulator (created if omitted)
 * @param {import("../styles/rule-cascade.js").CascadeLayer} [layer] - The layer
 *   the list sits in. Sheets that cascade together share one root layer.
 * @returns {PageRule[]}
 */
export function collectPageRules(cssRules, out = [], layer = createLayer()) {
	for (const rule of cssRules) {
		if (rule instanceof CSSPageRule) {
			out.push(...pageRulesFromCSSPageRule(rule, layer));
		} else if (rule instanceof CSSLayerStatementRule) {
			for (const name of rule.nameList) sublayer(layer, name);
		} else if (rule.cssRules) {
			const inner = rule instanceof CSSLayerBlockRule ? sublayer(layer, rule.name) : layer;
			collectPageRules(rule.cssRules, out, inner);
		}
	}
	return out;
}

const BARE_PAGE_PSEUDOS = new Set(["first", "left", "right", "blank"]);

/**
 * Parse an @page selector into an optional name, the bare pseudo-class
 * list, and `:nth()`'s An+B coefficients if present.
 *
 * Returns null for any selector the spec would drop as invalid: unknown
 * pseudo, missing/empty `:nth()` argument, argument on a bare pseudo, or
 * a malformed An+B expression.
 *
 * @param {string} selectorText
 * @returns {{ name: string|null, pseudo: string[], nth: {a: number, b: number}|null }|null}
 */
export function parsePageSelector(selectorText) {
	const s = (selectorText || "").trim();
	if (!s) return { name: null, pseudo: [], nth: null };

	let i = 0;
	let name = null;
	if (s[i] !== ":") {
		let j = i;
		while (j < s.length && s[j] !== ":") j++;
		name = s.slice(i, j).trim() || null;
		i = j;
	}

	const seen = new Set();
	const pseudo = [];
	let nth = null;
	while (i < s.length) {
		if (s[i] !== ":") return null;
		i++;
		let j = i;
		while (j < s.length && s[j] !== ":" && s[j] !== "(") j++;
		const pc = s.slice(i, j).trim().toLowerCase();
		i = j;

		let arg = null;
		if (s[i] === "(") {
			let depth = 1;
			const start = ++i;
			while (i < s.length && depth > 0) {
				if (s[i] === "(") depth++;
				else if (s[i] === ")") depth--;
				if (depth > 0) i++;
			}
			if (depth !== 0) return null;
			arg = s.slice(start, i);
			i++;
		}

		if (pc === "nth") {
			if (arg === null || !arg.trim()) return null;
			if (nth !== null) return null;
			const { a, b } = parseAnPlusB(arg);
			if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
			nth = { a, b };
		} else if (BARE_PAGE_PSEUDOS.has(pc)) {
			if (arg !== null) return null;
			if (seen.has(pc)) continue;
			seen.add(pc);
			pseudo.push(pc);
		} else {
			return null;
		}
	}

	return { name, pseudo, nth };
}

/**
 * Create a `PageRule` for each selector in a `CSSPageRule`'s list. Returns
 * none when a selector contains an unknown pseudo-class.
 *
 * @param {CSSPageRule} cssPageRule
 * @param {import("../styles/rule-cascade.js").CascadeLayer} layer
 * @returns {PageRule[]}
 */
function pageRulesFromCSSPageRule(cssPageRule, layer) {
	const selectors = cssPageRule.selectorText.split(",").map(parsePageSelector);
	if (selectors.includes(null)) return [];

	const style = cssPageRule.style;
	const margin = parseMargins(style);
	const padding = parseEdges(style, "padding");
	const border = parseBorders(style);

	const declarations = {
		size: style.getPropertyValue("size").trim() || null,
		margin,
		padding,
		border,
		order: Array.from(style),
		fontSize: style.getPropertyValue("font-size").trim() || null,
		pageOrientation: style.getPropertyValue("page-orientation").trim() || null,
		important: Object.fromEntries(
			Array.from(style, (property) => [property, style.getPropertyPriority(property) === "important"]),
		),
		layer,
		layerOrder: layer.path,
		counterReset: style.getPropertyValue("counter-reset").trim() || null,
		counterIncrement: style.getPropertyValue("counter-increment").trim() || null,
	};
	return selectors.map((selector) => new PageRule({ ...selector, ...declarations }));
}

function parseEdges(style, property) {
	const edges = {};
	let present = false;
	for (const side of PAGE_SIDES) {
		const value = style.getPropertyValue(`${property}-${side}`).trim() || null;
		edges[side] = value;
		if (value != null) present = true;
	}
	return present ? edges : null;
}

function parseBorders(style) {
	const border = {};
	let present = false;
	for (const side of PAGE_SIDES) {
		const edge = {};
		for (const field of ["width", "style", "color"]) {
			const value = style.getPropertyValue(`border-${side}-${field}`).trim() || null;
			edge[field] = value;
			if (value != null) present = true;
		}
		border[side] = edge;
	}
	return present ? border : null;
}

/**
 * Extract margin longhands from a CSSStyleDeclaration.
 * (Firefox doesn't always expand the shorthand in @page rules).
 *
 * @param {CSSStyleDeclaration} style
 * @returns {Record<string, string|null>|null} Margins by side
 */
function parseMargins(style) {
	const margins = parseEdges(style, "margin");
	if (margins) return margins;

	const shorthand = style.getPropertyValue("margin").trim();
	if (!shorthand) return null;
	const [top, right = top, bottom = top, left = right] = shorthand.split(/\s+/);
	return { top, right, bottom, left };
}

/**
 * Check if a CSS break value requires a specific page side.
 * Only left/right/recto/verso are side-specific; page/column/always are not.
 * @param {string} value
 * @returns {boolean}
 */
export function isSideSpecificBreak(value) {
	return value === "left" || value === "right" || value === "recto" || value === "verso";
}

/**
 * Return the physical page side a side-specific break value requires.
 * `left`/`right` are physical; `recto`/`verso` resolve through the page
 * progression (CSS Fragmentation 3 §3.1).
 *
 * @param {string} value
 * @param {"ltr"|"rtl"} [pageProgression="ltr"]
 * @returns {"left"|"right"|null}
 */
export function requiredPageSide(value, pageProgression = "ltr") {
	if (value === "right" || value === "left") return value;
	const rtl = pageProgression === "rtl";
	if (value === "recto") return rtl ? "left" : "right";
	if (value === "verso") return rtl ? "right" : "left";
	return null;
}

/**
 * Walk the break token tree to find the forcedBreakValue that triggered the break.
 * Follows the last child at each level (the active break path).
 * @param {BlockBreakToken|null} breakToken
 * @returns {string|null}
 */
export function resolveForcedBreakValue(breakToken) {
	return findForcedBreakToken(breakToken)?.forcedBreakValue ?? null;
}

/**
 * The token of the forced break a fragmentainer ended at.
 *
 * @param {import("../fragmentation/tokens.js").BreakToken|null} breakToken - Main-flow token
 * @returns {import("../fragmentation/tokens.js").BreakToken|null}
 */
export function findForcedBreakToken(breakToken) {
	if (!breakToken) return null;
	let current = breakToken;
	while (current.childBreakTokens && current.childBreakTokens.length > 0) {
		const lastChild = current.childBreakTokens[current.childBreakTokens.length - 1];
		if (lastChild.isForcedBreak && lastChild.forcedBreakValue) {
			return lastChild;
		}
		if (lastChild.isBreakBefore) break;
		current = lastChild;
	}
	return current.forcedBreakValue ? current : null;
}

/**
 * Resolve the break-before CSS value of the first child that will appear
 * on the next page. Used to detect side-specific breaks when blockOffset === 0
 * prevented the forced break from firing in BlockContainerAlgorithm.
 *
 * @param {LayoutNode} rootNode
 * @param {BlockBreakToken|null} breakToken
 * @returns {string|null}
 */
export function resolveNextPageBreakBefore(rootNode, breakToken) {
	if (!breakToken) {
		return propagatedBreakBefore(rootNode.children.find((child) => !child.isOutOfFlow));
	}
	let current = breakToken;
	while (current.childBreakTokens && current.childBreakTokens.length > 0) {
		const lastChild = current.childBreakTokens[current.childBreakTokens.length - 1];
		if (lastChild.isBreakBefore) {
			return propagatedBreakBefore(lastChild.node);
		}
		current = lastChild;
	}
	if (current.type === BREAK_TOKEN_INLINE) return null;

	const nextChild = findNextUnvisited(rootNode, breakToken).node;
	return propagatedBreakBefore(nextChild);
}

/**
 * Read the CSS `page` property from a node.
 * @param {LayoutNode} node
 * @returns {string|null}
 */
export function getNamedPage(node) {
	if (!node) return null;
	return node.page || null;
}

/**
 * Resolve a node's used `page` value from its own name or its ancestors.
 * CSS Paged Media §8.1: `page: auto` uses the nearest ancestor's non-auto
 * value, so a named section keeps its name on continuation pages.
 *
 * @param {LayoutNode|null} node
 * @param {LayoutNode[]} ancestors - Root first.
 * @returns {string|null}
 */
function usedNamedPage(node, ancestors) {
	const own = getNamedPage(node);
	if (own) return own;
	for (let i = ancestors.length - 1; i >= 0; i--) {
		const inherited = getNamedPage(ancestors[i]);
		if (inherited) return inherited;
	}
	return null;
}

/**
 * The page name of the box a page starts with. Floats and absolutely
 * positioned boxes take no part in page names. One that continues or was
 * pushed keeps the name its siblings ended with, and one that a break precedes
 * takes the name of the in-flow sibling after it.
 *
 * @param {{ node: LayoutNode, isDeferred?: boolean, isAbsolute?: boolean }} start
 * @param {LayoutNode} parent
 * @returns {string|null}
 */
function startPage({ node, isDeferred, isAbsolute }, parent) {
	if (!isOutOfFlow(node, parent)) return edgePage(node);
	const { children } = parent;
	const isInFlow = (child) => !child.isOutOfFlow;
	if (isDeferred || isAbsolute) return edgePage(children.findLast(isInFlow), true);
	return edgePage(children.slice(children.indexOf(node)).find(isInFlow));
}

/** Whether a box is out of flow. `float` has no effect on flex and grid items. */
function isOutOfFlow(node, parent) {
	return node.isOutOfFlow && (!node.isFloating || parent.collapsesChildMargins !== false);
}

/**
 * Walk the break token tree to find the named page for the next page.
 *
 * Determines which element will be first on the next page and reads the
 * used value of its CSS `page` property to drive @page rule resolution.
 *
 * @param {LayoutNode} rootNode
 * @param {BlockBreakToken|null} breakToken
 * @returns {string|null}
 */
export function resolveNamedPageForBreakToken(rootNode, breakToken) {
	if (!breakToken) {
		return edgePage(rootNode.children.find((child) => !child.isOutOfFlow)) ?? getNamedPage(rootNode);
	}

	// Ancestors of the node that starts the next page, collected on the way
	// down: the token tree mirrors the box tree, so the descent path is that
	// node's ancestor chain.
	const ancestors = [rootNode];
	let current = breakToken;
	while (current.childBreakTokens && current.childBreakTokens.length > 0) {
		const lastChild = current.childBreakTokens[current.childBreakTokens.length - 1];
		if (lastChild.isBreakBefore || isOutOfFlow(lastChild.node, ancestors.at(-1))) {
			return startPage(lastChild, ancestors.at(-1)) ?? usedNamedPage(null, ancestors);
		}
		ancestors.push(lastChild.node);
		current = lastChild;
	}

	if (current.type === BREAK_TOKEN_INLINE) {
		// The inline's own node is the last thing pushed, not an ancestor.
		return usedNamedPage(current.node, ancestors.slice(0, -1));
	}

	const next = findNextUnvisited(rootNode, breakToken);
	if (next.node) return startPage(next, next.ancestors.at(-1)) ?? usedNamedPage(null, next.ancestors);

	// Nothing unvisited above: the next page resumes inside the deepest box
	// the token names, which `ancestors` ends with.
	return usedNamedPage(null, ancestors);
}

/**
 * Find the next child that hasn't been fully laid out, given a break token,
 * plus the ancestor chain of the node it found. Walks from the deepest break
 * token child up to find a next sibling; how far it climbed is what decides
 * which enclosing boxes the next page is still inside.
 *
 * @param {LayoutNode} rootNode
 * @param {BlockBreakToken} breakToken
 * @returns {{ node: LayoutNode|null, ancestors: LayoutNode[] }}
 */
function findNextUnvisited(rootNode, breakToken) {
	const path = [];
	let current = breakToken;
	let parentNode = rootNode;
	while (current.childBreakTokens && current.childBreakTokens.length > 0) {
		const lastChild = current.childBreakTokens[current.childBreakTokens.length - 1];
		path.push({ parentNode, parentToken: current, childToken: lastChild });
		parentNode = lastChild.node;
		current = lastChild;
	}

	for (let i = path.length - 1; i >= 0; i--) {
		const { parentNode: parent, parentToken, childToken } = path[i];
		if (parentToken.hasSeenAllChildren || parentToken.isAtBlockEnd) continue;
		const children = parent.children;
		const idx = children.indexOf(childToken.node);
		if (idx !== -1 && idx + 1 < children.length) {
			return {
				node: children[idx + 1],
				ancestors: path.slice(0, i + 1).map((step) => step.parentNode),
			};
		}
	}

	return { node: null, ancestors: [] };
}
