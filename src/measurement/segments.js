import { INLINE_DISPLAYS } from "../layout/layout-node.js";
import { isForcedBreakValue } from "../fragmentation/tokens.js";
import { isPersistent } from "../markers.js";
import { hiddenDisplay, uaDisplay } from "../styles/ua-defaults.js";
import { hasNonCollapsibleText } from "../styles/css-values.js";
import { cascadedValue } from "../styles/css-wide-keywords.js";
import { collectDeclarations, elementDeclarations } from "../styles/rule-cascade.js";

export const SKIP_TAGS = new Set(["script", "style", "template"]);
export const SKIP_DISPLAYS = new Set(["table-column", "table-column-group", "none"]);

// Layer identity of presentational hints, which sit below every author layer.
export const PRESENTATIONAL_HINT = Symbol("presentational-hint");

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
 * @returns {{ breakBefore: string, breakAfter: string, page: string|null, isFloating: boolean, position: string, isInFlow: boolean, columnSpan: string|null }[]}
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
			isFloating: float !== "none",
			position,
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

// HTML elements whose UA display is block-level whatever their attributes.
export const UA_BLOCK_TAGS = new Set([
	"address", "article", "aside", "blockquote", "center", "dd", "details", "div",
	"dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2",
	"h3", "h4", "h5", "h6", "header", "hgroup", "hr", "li", "main", "menu", "nav",
	"ol", "p", "pre", "search", "section", "table", "ul",
]);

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

/**
 * Find where top-level content divides into segments, which are measured one
 * at a time. Works on content outside the document.
 *
 * @param {Element[]} elements - Top-level elements
 * @param {CSSStyleSheet[]} styles
 * @param {import("../styles/rule-cascade.js").CollectedRules} [displayRules] - The
 *   `display` declarations in `styles`
 * @returns {{ flowElements: Element[], breakProps: object[], boundaries: number[] }}
 *   `boundaries`: index in `flowElements` of each segment's first element
 */
export function findSegments(elements, styles, displayRules = collectDeclarations(styles, ["display"])) {
	const displays = resolveDisplayValues(elements, displayRules);
	// A skip-tag element generates no box. In the flow list it would still take
	// break properties and split a run of same-named pages around content that
	// never composes.
	const flowElements = elements.filter(
		(el) => !isPersistent(el) && !SKIP_DISPLAYS.has(displays.get(el)) && !SKIP_TAGS.has(el.localName),
	);
	const breakProps = resolveBreakProperties(flowElements, styles, displays);
	return { flowElements, breakProps, boundaries: findSegmentBoundaries(breakProps, flowElements, displays) };
}
