import { HAS_TYPED_OM } from "./computed-style-map.js";
import { parseSiblingSelectors } from "./sibling-selectors.js";

const HTML_NS = "http://www.w3.org/1999/xhtml";
// These HTML elements have no UA overrides for the non-inherited properties below.
const BOXES = new Set(["p", "div", "span", "li", "section", "article", "ul", "ol"]);
const INITIAL_PROPERTIES = [
	"column-count", "column-width", "contain", "float", "position", "transform",
	"break-before", "break-after", "break-inside", "page",
];

// Attributes with no presentational hint and no UA rule on the elements
// above: they change a computed value only through a selector or `attr()`.
const INERT_ATTRIBUTE = /^(?:id|title|role|(?:data|aria)-.+)$/;
// Styled by content-measure's host sheet, which StyleCache does not scan.
const MEASURE_ATTRIBUTES = new Set(["data-resumed", "data-measure-margin", "data-measure-hidden", "data-fixed-inline-size", "data-child-inline-space", "data-child-block-space"]);
// `[name`, `[ns|name`, `[*|name`, `[|name`; in `[lang|=x]` the bar is an operator.
const ATTRIBUTE_SELECTOR = /\[\s*(?:(?:[\w-]*|\*)\|(?!=))?((?:[\w-]|[\u0080-\uffff])+)/g;
const ATTR_FUNCTION = /attr\(\s*([^\s,)]+)/gi;
const STAMP = "[data-ref~=";
// Group rules that apply alike to every sibling under one parent.
const TRANSPARENT_GROUPS = new Set(["CSSMediaRule", "CSSSupportsRule", "CSSLayerBlockRule"]);

// Structural matches rewritten by StyleResolver are part of the data-ref key.
// Other stateful selectors can distinguish siblings with identical attributes.
const VARIABLE_SELECTOR = /[+~\\]|:(?!host\b|scope\b|root\b|not\(|is\(|where\()/i;

function canShareRule(rule) {
	if (rule.cssRules?.length) return false;
	if (/sibling-index\(|random\(|animation|transition|\\/i.test(rule.style.cssText)) return false;
	if (!VARIABLE_SELECTOR.test(rule.selectorText)) return true;
	return parseSiblingSelectors(rule.selectorText).every(
		({ subject, rewritten }) => rewritten || !VARIABLE_SELECTOR.test(subject),
	);
}

// Collect the attribute names a style rule can observe. Over-reporting only
// costs sharing; a name missed here would share records between siblings the
// rule tells apart. Escaped names already disable sharing in `canShareRule`.
// A rewritten branch is read back as the author wrote it, which leaves out
// its own `data-ref` stamp.
function addReferences(rule, referenced) {
	const text = rule.selectorText;
	const selectors = text.includes(STAMP)
		? parseSiblingSelectors(text).map(({ selector }) => selector)
		: [text];
	for (const selector of selectors) {
		if (selector.includes("#")) referenced.add("id");
		for (const [, name] of selector.matchAll(ATTRIBUTE_SELECTOR)) {
			referenced.add(name.toLowerCase());
		}
	}
	for (const [, name] of rule.style.cssText.matchAll(ATTR_FUNCTION)) {
		referenced.add(name.slice(name.lastIndexOf("|") + 1).toLowerCase());
	}
}

/**
 * Cache computed properties for equivalent siblings: elements with the same
 * parent node, local name, `class` and `data-ref`, adjacent or not. Records
 * are kept per parent for one style epoch, and geometry always belongs to
 * the individual box.
 *
 * @param {CSSStyleSheet[]} sheets - Every sheet that styles the measurement
 *   tree, handler rules included
 * @returns {StyleCache} Cache for one measurement tree
 */
export class StyleCache {
	#defaults = null;
	#share = true;
	#referenced = new Set();
	#epoch;
	#runs = new WeakMap();

	constructor(sheets) {
		if (!HAS_TYPED_OM) return;
		const declared = new Set();
		for (const sheet of sheets) this.#collect(sheet.cssRules, declared);
		if (declared.has("all")) return;

		// Null selects the layout getter's initial value. An absent key needs a read.
		this.#defaults = Object.create(null);
		for (const name of INITIAL_PROPERTIES) {
			if (!declared.has(name)) this.#defaults[name] = null;
		}
		const sizes = ["height", "width", "block-size"];
		for (const prefix of ["min-", "max-"]) {
			if (!sizes.some((size) => declared.has(prefix + size))) {
				this.#defaults[prefix + "block-size"] = null;
			}
		}
	}

	#collect(rules, declared) {
		for (const rule of rules) {
			if (rule.type === CSSRule.PAGE_RULE) continue;
			if (rule.style) {
				for (const property of rule.style) declared.add(property);
			}
			if (rule instanceof CSSStyleRule) {
				addReferences(rule, this.#referenced);
				if (this.#share) this.#share = canShareRule(rule);
			}
			if (rule.cssRules?.length) {
				if (!TRANSPARENT_GROUPS.has(rule.constructor.name)) this.#share = false;
				this.#collect(rule.cssRules, declared);
			}
		}
	}

	/**
	 * The record `ElementLayoutNode` keeps `element`'s computed values on.
	 * Equivalent siblings receive the same object within one epoch, so a
	 * value one node stores on it is seen by the others. The key `snapshot`
	 * is reserved for the node's box snapshot. For any other property, `null`
	 * means "use the initial value" and an absent key means "read it".
	 *
	 * @param {Element} element - A connected element in the measurement tree
	 * @param {number} epoch - The flow's current style epoch
	 * @returns {Object<string, *>} A record, possibly shared with siblings
	 */
	values(element, epoch) {
		// Sheets in a shadow root style its host (`:host`) and slotted children
		// (`::slotted`) out of sight of `sheets`. A closed root, and the slot
		// assignment it makes, cannot be detected.
		if (
			!this.#defaults ||
			element.namespaceURI !== HTML_NS ||
			!BOXES.has(element.localName) ||
			element.shadowRoot ||
			element.assignedSlot
		) {
			return Object.create(null);
		}
		let share = this.#share;
		for (const { name } of element.attributes) {
			if (name === "class" || name === "data-ref") continue;
			if (MEASURE_ATTRIBUTES.has(name)) {
				share = false;
				continue;
			}
			// Inline styles and presentational hints set values no sheet declares.
			if (!INERT_ATTRIBUTE.test(name)) return Object.create(null);
			if (this.#referenced.has(name.toLowerCase())) share = false;
		}
		const parent = element.parentNode;
		if (!share || !parent) return Object.create(this.#defaults);

		if (epoch !== this.#epoch) {
			this.#epoch = epoch;
			this.#runs = new WeakMap();
		}
		let run = this.#runs.get(parent);
		if (!run) this.#runs.set(parent, (run = new Map()));
		const key = JSON.stringify([
			element.localName, element.getAttribute("class"), element.getAttribute("data-ref"),
		]);
		let values = run.get(key);
		if (!values) run.set(key, (values = Object.create(this.#defaults)));
		return values;
	}
}
