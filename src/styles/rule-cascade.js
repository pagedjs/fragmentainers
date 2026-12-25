/**
 * The author declarations that apply to an element held off the document,
 * in cascade order. `getComputedStyle` has nothing to report there, so the
 * style rules are walked and matched by hand.
 *
 * What cannot be known off the document is marked instead of guessed: a
 * rule in `@scope` or `@container`, and a value holding `var()`, yield
 * uncertain declarations, which `cascadedValue()` reports as unresolved when
 * one of them would win.
 *
 * @module
 */

import {
	compareSpecificity,
	replaceNestingSelector,
	selectorSpecificity,
	splitSelectorList,
	tokenizeSelector,
} from "./selector-utils.js";
import { wrappersActive } from "./walk-rules.js";
import { STYLE_ATTRIBUTE } from "./css-wide-keywords.js";

/**
 * @typedef {object} CascadeLayer
 * @property {Map<string, CascadeLayer>} named - Sublayers by name
 * @property {CascadeLayer[]} sublayers - Every sublayer, in declaration order
 * @property {number[]} path - Declaration position at each level of nesting
 * @property {number} rank - Position in the layer order of normal declarations
 */

/**
 * @typedef {object} CollectedRule
 * @property {string} selector - One complex selector, nesting resolved. For
 *   an uncertain rule, only its subject compound
 * @property {number[]} spec - Specificity
 * @property {number} order - Source order
 * @property {CascadeLayer} layer - The layer the rule sits in
 * @property {number} rank - Layer position, the unlayered rules highest
 * @property {boolean} scoped - Whether the rule sits in an `@scope`
 * @property {boolean} uncertain - Whether the walk could not tell if the
 *   rule applies
 * @property {Record<string, import("./css-wide-keywords.js").Declaration & { important: boolean }>} declared
 */

/**
 * @typedef {object} CollectedRules
 * @property {CollectedRule[]} rules - In ascending cascade order for normal
 *   declarations
 * @property {string[]} properties - The properties that were read
 * @property {boolean} layered - Whether any rule sits in a cascade layer
 */

/**
 * @param {number[]} [path] - Empty for the unlayered rules
 * @returns {CascadeLayer}
 */
export function createLayer(path = []) {
	return { named: new Map(), sublayers: [], path, rank: 0 };
}

/**
 * The sublayer a `@layer` name declares or reopens. A dotted name walks down
 * one layer per segment, so `@layer a { @layer b }` and `@layer a.b` reach
 * the same layer; every anonymous block is a layer of its own (CSS Cascade 5
 * §6.4.2).
 *
 * @param {CascadeLayer} parent
 * @param {string} name - Empty for an anonymous layer
 * @returns {CascadeLayer}
 */
export function sublayer(parent, name) {
	if (!name) {
		const anonymous = createLayer([...parent.path, parent.sublayers.length]);
		parent.sublayers.push(anonymous);
		return anonymous;
	}
	let layer = parent;
	for (const part of name.split(".")) {
		let child = layer.named.get(part);
		if (!child) {
			child = createLayer([...layer.path, layer.sublayers.length]);
			layer.named.set(part, child);
			layer.sublayers.push(child);
		}
		layer = child;
	}
	return layer;
}

/**
 * Number the layers in the order of normal declarations. CSS Cascade 5
 * §6.4.3: layers apply in the order first declared, and a layer's own rules
 * come after all its sublayers, as the unlayered rules come after every
 * layer.
 *
 * @param {CascadeLayer} layer
 * @param {number} [next] - First free rank
 * @returns {number} The next free rank
 */
function rankLayers(layer, next = 0) {
	for (const child of layer.sublayers) next = rankLayers(child, next);
	layer.rank = next;
	return next + 1;
}

// CSS Values 5 Appendix A: an arbitrary substitution function, or a custom
// function, is replaced at computed-value time, from data a reader off the
// document does not have.
const SUBSTITUTION = /(?:^|[^\w-])(?:var|env|attr|if|--[^\s()]+)\(/i;

// Longhands that `all` covers and a block seldom declares beside it.
const ALL_PROBES = ["orphans", "widows", "break-inside", "break-after", "break-before"];

/**
 * The value of an `!important` `all` in a declaration block, null when the
 * block has none. Chromium stops serializing the shorthand once a longhand
 * follows it in the block, so the value is then read off a longhand the
 * block does not declare itself.
 *
 * @param {CSSStyleDeclaration} style
 * @returns {string|null}
 */
function importantAll(style) {
	if (style.getPropertyPriority("all") !== "important") return null;
	const value = style.getPropertyValue("all").trim();
	if (value) return value;
	const declared = new Set();
	for (let i = 0; i < style.length; i++) declared.add(style[i]);
	for (const probe of ALL_PROBES) {
		if (!declared.has(probe)) return style.getPropertyValue(probe).trim() || null;
	}
	return null;
}

/**
 * Read the declarations of `properties` from one declaration block: a style
 * rule's or the style attribute's.
 *
 * @param {CSSStyleDeclaration} style
 * @param {string[]} properties
 * @returns {Record<string, { value: string, important: boolean, uncertain: boolean }>|null}
 *   Null when the block declares none of them. `uncertain` marks a value
 *   that is substituted at computed-value time
 */
export function readDeclarations(style, properties) {
	let declared = null;
	let all;
	for (const property of properties) {
		let value = style.getPropertyValue(property).trim();
		if (!value) continue;
		let important = style.getPropertyPriority(property) === "important";
		// `all: <keyword> !important`: CSSOM reports the longhands it covers
		// as normal, and a normal longhand declared after it as if that had
		// won. Whatever is not itself !important takes the shorthand's value.
		if (!important) {
			if (all === undefined) all = importantAll(style);
			if (all !== null) {
				value = all;
				important = true;
			}
		}
		declared ??= {};
		declared[property] = { value, important, uncertain: SUBSTITUTION.test(value) };
	}
	return declared;
}

/**
 * The compound a selector's subject must match, with `:scope` dropped: what
 * is left to test when the rest of the selector depends on a scoping root
 * the reader cannot place.
 *
 * @param {string} selector - One complex selector
 * @returns {string}
 */
function subjectCompound(selector) {
	const compound = tokenizeSelector(selector).at(-1)?.compound ?? "";
	return compound.replace(/:scope\b/gi, "") || "*";
}

// Ascending cascade order of normal declarations within the author origin
// (CSS Cascade 6 §2.1): layer, specificity, scope proximity, source order.
// Any scoped declaration is nearer its scoping root than an unscoped one.
function cascadeLess(x, y) {
	return (
		x.rank - y.rank ||
		compareSpecificity(x.spec, y.spec) ||
		x.scoped - y.scoped ||
		x.order - y.order
	);
}

/**
 * Collect the declarations of `properties` from every style rule that can
 * apply, one entry per selector branch, nested rules included.
 *
 * @param {CSSStyleSheet[]} styles - Adopted stylesheets
 * @param {string[]} properties - Property names to read
 * @returns {CollectedRules}
 */
export function collectDeclarations(styles, properties) {
	const unlayered = createLayer();
	const rules = [];
	let order = 0;

	const add = (branches, style, context) => {
		const declared = readDeclarations(style, properties);
		if (!declared) return;
		for (const { selector, spec } of branches) {
			rules.push({
				selector,
				spec,
				order: order++,
				layer: context.layer,
				scoped: context.scoped,
				uncertain: context.uncertain,
				declared,
			});
		}
	};

	// CSS Nesting 1 §4: `&` stands for the parent rule's selector list, and
	// for what `:scope` matches where there is no parent rule.
	const branch = (selector, context) => {
		let resolved = selector;
		if (selector.includes("&")) {
			let parent = ":root";
			if (context.parent) parent = `:is(${context.parent.map((b) => b.selector).join(", ")})`;
			else if (context.scoped) parent = ":scope";
			resolved = replaceNestingSelector(selector, parent);
		}
		return {
			selector: context.uncertain ? subjectCompound(resolved) : resolved,
			spec: selectorSpecificity(resolved),
		};
	};

	const walk = (ruleList, context) => {
		for (const rule of ruleList) {
			switch (rule.constructor.name) {
				case "CSSStyleRule": {
					const branches = splitSelectorList(rule.selectorText).map((selector) =>
						branch(selector, context),
					);
					add(branches, rule.style, context);
					if (rule.cssRules?.length) walk(rule.cssRules, { ...context, parent: branches });
					break;
				}
				// CSS Nesting 1 §5: bare declarations inside a nested group
				// rule, or after a nested rule, take the parent rule's selector.
				case "CSSNestedDeclarations":
					add(context.parent ?? [{ selector: "*", spec: [0, 0, 0] }], rule.style, context);
					break;
				case "CSSLayerStatementRule":
					for (const name of rule.nameList) sublayer(context.layer, name);
					break;
				case "CSSLayerBlockRule":
					walk(rule.cssRules, { ...context, layer: sublayer(context.layer, rule.name) });
					break;
				case "CSSMediaRule":
					if (wrappersActive([`@media ${rule.conditionText}`])) walk(rule.cssRules, context);
					break;
				case "CSSSupportsRule":
					if (wrappersActive([`@supports ${rule.conditionText}`])) walk(rule.cssRules, context);
					break;
				// CSS Transitions 2 §3.3: read only for the style a transition starts from.
				case "CSSStartingStyleRule":
					break;
				// Scoping root: an ancestor in the rendered tree, which the
				// source held off the document does not have.
				case "CSSScopeRule":
					walk(rule.cssRules, { ...context, scoped: true, uncertain: true, parent: null });
					break;
				// @container, and any conditional group not known here.
				default:
					if (rule.cssRules) walk(rule.cssRules, { ...context, uncertain: true });
			}
		}
	};

	for (const sheet of styles) {
		let ruleList;
		try {
			ruleList = sheet.cssRules;
		} catch {
			// Cross-origin sheet: its rules cannot be read.
			continue;
		}
		walk(ruleList, { layer: unlayered, scoped: false, uncertain: false, parent: null });
	}

	rankLayers(unlayered);
	for (const rule of rules) {
		rule.rank = rule.layer.rank;
		for (const declaration of Object.values(rule.declared)) {
			declaration.layer = rule.layer;
			declaration.rank = rule.rank;
			declaration.uncertain ||= rule.uncertain;
		}
	}
	rules.sort(cascadeLess);
	return { rules, properties, layered: unlayered.sublayers.length > 0 };
}

/**
 * The declarations that apply to one element, by property.
 *
 * @param {Element} el
 * @param {CollectedRules} collected - From collectDeclarations()
 * @returns {(property: string) => import("./css-wide-keywords.js").Declaration[]}
 *   One property's declarations in ascending cascade order, the winner last
 */
export function elementDeclarations(el, collected) {
	const matched = collected.rules.filter((rule) => {
		try {
			return el.matches(rule.selector);
		} catch {
			// Relative to a scoping root, or left invalid without `:scope`.
			return rule.uncertain;
		}
	});
	const inline = el.hasAttribute("style")
		? readDeclarations(el.style, collected.properties)
		: null;

	return (property) => {
		const normal = [];
		const important = [];
		for (const rule of matched) {
			const declaration = rule.declared[property];
			if (declaration) (declaration.important ? important : normal).push(declaration);
		}
		// CSS Cascade 5 §6.1: among !important declarations the layer order
		// reverses. The sort is stable, so each layer keeps its specificity
		// and source order.
		if (collected.layered && important.length > 1) important.sort((x, y) => y.rank - x.rank);
		// CSS Cascade 5 §6.1: the style attribute outranks every rule of its
		// importance, whatever the layer.
		const own = inline?.[property];
		if (own) {
			(own.important ? important : normal).push({
				value: own.value,
				layer: STYLE_ATTRIBUTE,
				rank: Infinity,
				uncertain: own.uncertain,
			});
		}
		return [...normal, ...important];
	};
}
