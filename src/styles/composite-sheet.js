import { FIRST_LETTER_OVERRIDES_TEXT, OVERRIDES_TEXT } from "./overrides.js";
import { UA_DEFAULTS_HOST_TEXT } from "./ua-defaults.js";
import { walkRules } from "./walk-rules.js";

function sheetText(sheet) {
	if (!sheet) return "";
	try {
		return [...sheet.cssRules].map((r) => r.cssText).join("\n");
	} catch {
		return "";
	}
}

/**
 * Build the composite scoped stylesheet text for a Fragmenter.
 *
 * The original author sheets in `document.styleSheets` already cascade
 * to fragment-container content. The composite layers on top, scoped via
 * `@scope (fragment-container) { ... }`:
 *
 *   `@layer { UA defaults }`             — lowest priority, page-based flows only
 *   body-rewriter rules                  — unlayered, normal
 *   engine line-height rules             — unlayered
 *   handler sheets                       — unlayered
 *   OVERRIDES                            — unlayered, !important, last
 *
 * Source order within `!important` rules decides cascade tiebreaks; OVERRIDES
 * sits last so split-edge rules win over handler sheets.
 *
 * @param {CSSStyleSheet[]} handlerSheets — the flow's `context.styleSheets`,
 *   engine sheet first
 * @param {CSSStyleSheet|null} injectedSheet — handler-rule sheet appended
 *   by registry.processRules(); included verbatim
 * @param {{ isPageBased?: boolean, withUaLayer?: boolean, withFirstLetter?: boolean }} [options] — `isPageBased`
 *   mirrors the flag the flow measured with. The UA body margin is only
 *   restated for page-based flows, matching the measurement sheet; emitting it
 *   for column/region flows would inset every fragmentainer by a margin layout
 *   never accounted for. `withUaLayer: false` leaves the UA layer to a sheet
 *   of its own (see `buildUaLayerText`). `withFirstLetter: false` leaves out
 *   the `::first-letter` reset (see `FIRST_LETTER_OVERRIDES_TEXT`).
 * @returns {string}
 */
export function buildCompositeText(
	handlerSheets,
	injectedSheet,
	{ isPageBased = true, withUaLayer = true, withFirstLetter = true } = {},
) {
	const parts = isPageBased && withUaLayer ? [uaLayerText()] : [];

	const injectedText = sheetText(injectedSheet);
	if (injectedText) parts.push(injectedText);

	for (const sheet of handlerSheets ?? []) {
		const text = sheetText(sheet);
		if (text) parts.push(text);
	}

	if (withFirstLetter) parts.push(FIRST_LETTER_OVERRIDES_TEXT);
	parts.push(OVERRIDES_TEXT);

	return `@scope (fragment-container) {\n${parts.join("\n")}\n}`;
}

function uaLayerText() {
	return `@layer fragmentainers-ua {\n${UA_DEFAULTS_HOST_TEXT}\n}`;
}

/**
 * Keep the UA defaults in a static sheet. Changing a document sheet that
 * declares a cascade layer forces Chromium to lay out the measurement
 * shadow tree again. The composite rule can change between segments.
 *
 * @returns {string}
 */
export function buildUaLayerText() {
	return `@scope (fragment-container) {\n${uaLayerText()}\n}`;
}

/**
 * Whether any rule in the sheets can style a first letter. A sheet whose
 * rules cannot be read counts as one that does.
 *
 * @param {Iterable<CSSStyleSheet>} sheets
 * @returns {boolean}
 */
export function stylesFirstLetter(sheets) {
	let found = false;
	for (const sheet of sheets) {
		try {
			walkRules(sheet.cssRules, (rule) => {
				if (found || !rule.selectorText) return;
				// The rule walk stops at style rules: nested rules are read from the text.
				const text = rule.cssRules?.length > 0 ? rule.cssText : rule.selectorText;
				found = /:first-letter\b/i.test(text);
			});
		} catch {
			return true;
		}
		if (found) return true;
	}
	return false;
}
