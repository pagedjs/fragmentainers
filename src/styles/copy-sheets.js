/**
 * Copy stylesheets into constructed ones, which a shadow root can adopt. The
 * copies are in cascade order and keep `media`, `disabled` and the base URL.
 * A constructed sheet cannot hold `@import`, so each imported sheet gets
 * copies of its own, wrapped in the conditions of its import. Sheets whose
 * rules cannot be read are skipped.
 *
 * @param {Iterable<CSSStyleSheet>} sheets
 * @returns {{ styles: CSSStyleSheet[], fontFaces: CSSFontFaceRule[] }}
 */
export function copySheets(sheets) {
	const copies = { styles: [], fontFaces: [] };
	for (const sheet of sheets) {
		copyRules(sheet, [], { media: sheet.media, disabled: sheet.disabled }, copies);
	}
	return copies;
}

function copyRules(source, wrappers, options, copies) {
	let rules;
	try {
		rules = source.cssRules;
	} catch {
		return;
	}
	let text = "";
	const flush = () => {
		if (!text) return;
		const copy = new CSSStyleSheet({ ...options, baseURL: source.href ?? undefined });
		copy.replaceSync(wrappers.reduceRight((css, wrapper) => `${wrapper} { ${css} }`, text));
		copies.styles.push(copy);
		text = "";
	};
	for (const rule of rules) {
		// Chromium resolves copied @font-face URLs against the document even
		// with baseURL set. The original face is already in document.fonts.
		if (rule instanceof CSSFontFaceRule) {
			copies.fontFaces.push(rule);
			continue;
		}
		if (!(rule instanceof CSSImportRule)) {
			text += `${rule.cssText}\n`;
			continue;
		}
		// CSS Cascade 5 §6.4.3: a @layer statement before an import sets the layer
		// order, so its copy has to come first.
		flush();
		if (rule.styleSheet) {
			copyRules(rule.styleSheet, [...wrappers, ...importConditions(rule)], options, copies);
		}
	}
	flush();
}

function importConditions({ media, supportsText, layerName }) {
	const conditions = [];
	if (media.mediaText) conditions.push(`@media ${media.mediaText}`);
	if (supportsText) conditions.push(`@supports (${supportsText})`);
	// An anonymous layer has an empty name.
	if (layerName !== null) conditions.push(`@layer ${layerName}`);
	return conditions;
}
