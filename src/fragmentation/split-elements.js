import { FRAGMENT_SEPARATOR } from "../styles/fragment-ids.js";

/** @import { CloneMap } from "./clone-map.js" */

/**
 * One fragment of a box that is split.
 *
 * @typedef {object} SplitFragment
 * @property {Element} el - The fragment's clone
 * @property {Element} source
 * @property {number} number - One-based fragment number
 * @property {number|null} next - Number of the fragment that follows, or null for the last one
 */

const CHAIN = "chain";
const CONTAINER = "container";

// Chromium gives these a structure type in a tagged PDF. A generic box such as
// a `div` has none, so splitting it adds nothing to the tree.
const CHAINED_TAGS =
	"p, h1, h2, h3, h4, h5, h6, hgroup, blockquote, li, tr, td, th, caption, figure, figcaption, " +
	"article, aside, address, fieldset, legend";
// HTML-AAM gives list items and table rows their roles only inside a list or a
// table, so a continuation of one of these has to keep its role.
const CONTAINER_TAGS = "ul, ol, menu, table, thead, tbody, tfoot";
const CONTAINER_ROLE_RE = /^\s*(?:list|table|rowgroup)\s*$/i;
const TABLE_PARTS = "thead, tbody, tfoot, tr, td, th, caption";
const PRESENTATIONAL = '[role="none" i], [role="presentation" i]';
const UNJOINED = '[aria-hidden="true"], [tabindex], [contenteditable]';
const UNOWNED = "colgroup, col, frag-pseudo, script, style, template";
// A `url(#id)` inside an svg refers to an element of the same svg.
const NUMBERED = "[id]:not(svg *)";

let flowCount = 0;

/**
 * Names the fragments of one flow's elements. The first fragment of an element
 * has the author's id, or a generated one where an id is needed and the author
 * gave none. Fragment n has the same id followed by `~n`.
 *
 * @returns {FragmentNames} Names for one flow
 */
export class FragmentNames {
	#prefix = `frag${++flowCount}-`;
	#count = 0;
	/** @type {WeakMap<Element, string>} */
	#generated = new WeakMap();

	/**
	 * @param {Element} source
	 * @param {number} [number] - One-based fragment number
	 * @returns {string}
	 */
	get(source, number = 1) {
		let name = source.id || this.#generated.get(source);
		if (!name) {
			name = `${this.#prefix}${++this.#count}`;
			this.#generated.set(source, name);
		}
		return number > 1 ? `${name}${FRAGMENT_SEPARATOR}${number}` : name;
	}
}

/**
 * Add a fragment number to the author's ids on a clone and inside it, for a
 * clone that shows its source's content again.
 *
 * @param {Element} el
 * @param {number} number - One-based fragment number
 * @returns {void}
 */
export function numberIds(el, number) {
	if (el.id) el.id += `${FRAGMENT_SEPARATOR}${number}`;
	for (const child of el.querySelectorAll(NUMBERED)) child.id += `${FRAGMENT_SEPARATOR}${number}`;
}

/**
 * Take a clone that repeats content shown earlier out of the accessibility
 * tree, and number its ids. The first showing is left as it is.
 *
 * `aria-hidden` leaves a focusable descendant in the tree, so the clone's links
 * also need `interactivity: inert` in print to stay out of a tagged PDF.
 *
 * @param {Element} el
 * @param {number} number - Which showing of the content this is, counted from 1
 * @returns {void}
 */
export function hideRepeated(el, number) {
	if (number === 1) return;
	numberIds(el, number);
	el.setAttribute("aria-hidden", "true");
}

/**
 * How a split element's fragments are joined, or null when they are left alone.
 *
 * @param {Element} source
 * @returns {string|null}
 */
function joinKind(source) {
	if (source.matches(UNJOINED)) return null;
	// ARIA 1.2 §7.2: a presentational table or list passes that on to the
	// parts it requires. `aria-owns` on a part would bring its role back.
	const owner = source.matches(TABLE_PARTS)
		? source.closest("table")
		: source.matches("li") ? source.parentElement : null;
	if (owner?.matches(PRESENTATIONAL)) return null;

	const role = source.getAttribute("role");
	if (role) return CONTAINER_ROLE_RE.test(role) ? CONTAINER : null;
	if (source.matches(CONTAINER_TAGS)) return CONTAINER;
	return source.matches(CHAINED_TAGS) ? CHAIN : null;
}

/**
 * The clones of a box's children, including those inside a slice or column
 * wrapper that the compositor put around them.
 *
 * @param {Element} el
 * @param {CloneMap} cloneMap
 * @returns {Element[]}
 */
function childClones(el, cloneMap) {
	return [...el.children].flatMap((child) =>
		cloneMap.get(child) ? [child] : childClones(child, cloneMap),
	);
}

function own(el, ids) {
	const owned = [el.getAttribute("aria-owns"), ...ids].filter(Boolean).join(" ");
	if (owned) el.setAttribute("aria-owns", owned);
}

/**
 * Join the first fragment of a list or table to the children that start later,
 * or give the children that start in a later fragment the ids it refers to.
 *
 * @param {SplitFragment} fragment
 * @param {CloneMap} cloneMap
 * @returns {void}
 */
function joinContainer({ el, source, number }, cloneMap) {
	// Chromium takes a table with few rows and no header for a layout table,
	// which leaves its rows without a table around them.
	if (source.localName === "table") el.setAttribute("role", "table");

	const clones = childClones(el, cloneMap);
	if (number === 1) {
		const shown = new Set(clones.map((clone) => cloneMap.get(clone)));
		const later = [...source.children].filter((child) => !shown.has(child) && !child.matches(UNOWNED));
		own(el, later.map((child) => cloneMap.names.get(child)));
		return;
	}
	for (const clone of clones) {
		if (clone.id || clone.matches(`[data-split-from], [data-repeated], ${UNOWNED}`)) continue;
		clone.id = cloneMap.names.get(cloneMap.get(clone));
	}
}

/**
 * Join the split boxes built for one page to their other fragments in the
 * accessibility tree, which a tagged PDF's structure follows. Each fragment
 * owns the next one through `aria-owns`, and the first fragment of a list or
 * table owns every child that starts later. An id can be named before its
 * element is composed, and one that never appears is ignored, so no page
 * depends on what an earlier one recorded.
 *
 * @param {CloneMap} cloneMap - The flow's map, whose `splits` are used up
 * @returns {void}
 */
export function joinSplits(cloneMap) {
	for (const fragment of cloneMap.splits.splice(0)) {
		const { el, source, number, next } = fragment;
		if (el.hasAttribute("data-past-block-end") && !el.hasChildNodes()) {
			// The box finished earlier and only holds its place beside the boxes
			// that go on.
			el.setAttribute("role", "generic");
			continue;
		}
		const kind = joinKind(source);
		if (number > 1 && (kind || source.id)) el.id = cloneMap.names.get(source, number);
		if (!kind) continue;

		// The first fragment has what the author's own `aria-owns` names.
		if (number > 1) el.removeAttribute("aria-owns");
		if (kind === CONTAINER) {
			joinContainer(fragment, cloneMap);
			continue;
		}
		if (number > 1) el.setAttribute("role", "generic");
		if (next) own(el, [cloneMap.names.get(source, next)]);
	}
}
