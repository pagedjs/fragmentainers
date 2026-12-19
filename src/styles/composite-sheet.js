import { OVERRIDES_TEXT } from "./overrides.js";
import { UA_DEFAULTS, UA_DEFAULTS_HOST_TEXT } from "./ua-defaults.js";
import { emitNeutralizationCss } from "./neutralize-structural-pseudos.js";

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
 *   neutralize structural-pseudo rules   — unlayered, !important
 *   StyleResolver per-element overrides  — unlayered, !important
 *   OVERRIDES                            — unlayered, !important, last
 *
 * Source order within `!important` rules decides cascade tiebreaks; OVERRIDES
 * sits last so split-edge neutralization wins over StyleResolver replays.
 *
 * @param {{ sheets: CSSStyleSheet[] }} contentStyles
 * @param {CSSStyleSheet[]} handlerSheets — per-flow sheets from
 *   handlers.getAdoptedSheets() (StyleResolver, EmulatePrintPixelRatio)
 * @param {CSSStyleSheet|null} injectedSheet — handler-rule sheet appended
 *   by registry.processRules(); included verbatim, not neutralized
 * @param {{ isPageBased?: boolean, withUaLayer?: boolean }} [options] — `isPageBased`
 *   mirrors the flag the flow measured with. The UA body margin is only
 *   restated for page-based flows, matching the measurement sheet; emitting it
 *   for column/region flows would inset every fragmentainer by a margin layout
 *   never accounted for. `withUaLayer: false` leaves the UA layer to a sheet
 *   of its own (see `buildUaLayerText`).
 * @returns {string}
 */
export function buildCompositeText(
	contentStyles,
	handlerSheets,
	injectedSheet,
	{ isPageBased = true, withUaLayer = true } = {},
) {
	const authorSheets = (contentStyles?.sheets ?? []).filter(
		(s) => s !== UA_DEFAULTS && s !== injectedSheet,
	);

	const parts = isPageBased && withUaLayer ? [uaLayerText()] : [];

	const injectedText = sheetText(injectedSheet);
	if (injectedText) parts.push(injectedText);

	const neutralizeText = emitNeutralizationCss(authorSheets);
	if (neutralizeText) parts.push(neutralizeText);

	for (const sheet of handlerSheets ?? []) {
		const text = sheetText(sheet);
		if (text) parts.push(text);
	}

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
 * Build the composite scoped stylesheet as a fresh CSSStyleSheet.
 * Convenience wrapper around `buildCompositeText` for callers that
 * don't already own a sheet.
 *
 * @param {{ sheets: CSSStyleSheet[] }} contentStyles - Author styles
 * @param {CSSStyleSheet[]} handlerSheets - Handler-generated stylesheets
 * @param {CSSStyleSheet|null} injectedSheet - Registry-injected stylesheet
 * @param {{ isPageBased?: boolean }} [options] - Flow mode options
 * @returns {CSSStyleSheet}
 */
export function buildCompositeSheet(contentStyles, handlerSheets, injectedSheet, options) {
	const sheet = new CSSStyleSheet();
	sheet.replaceSync(buildCompositeText(contentStyles, handlerSheets, injectedSheet, options));
	return sheet;
}
