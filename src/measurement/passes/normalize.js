import { getLineHeight, setTargetDevicePixelRatio } from "../line-box.js";
import { parseNumeric } from "../../styles/css-values.js";
import { matchFragmentIds } from "../../styles/fragment-ids.js";
import { splitSelectorList } from "../../styles/selector-utils.js";

const BODY_HTML_RE = /^(body|html)\b/i;

/**
 * Wrap each comma-separated selector part in :where() for zero specificity.
 */
function wrapInWhere(selectorText) {
	return splitSelectorList(selectorText)
		.map((s) => `:where(${s})`)
		.join(", ");
}

/**
 * Resolve a CSS font-size value to pixels.
 */
function resolveFontSize(value, defaultSize) {
	if (!value) return null;
	const named = {
		"xx-small": 9,
		"x-small": 10,
		small: 13,
		medium: 16,
		large: 18,
		"x-large": 24,
		"xx-large": 32,
		smaller: defaultSize * 0.83,
		larger: defaultSize * 1.2,
	};
	if (named[value] !== undefined) return named[value];

	const v = parseNumeric(value);
	if (!v) return null;
	if (v.unit === "em" || v.unit === "rem") return v.value * defaultSize;
	if (v.unit === "percent") return (v.value / 100) * defaultSize;
	try {
		return v.to("px").value;
	} catch {
		return null;
	}
}

/**
 * Generates line-height normalization styles for fragment rendering.
 *
 * Browsers round `line-height: normal` to device pixels. The screen stylesheet
 * sets explicit values matching the target DPR for composed fragments.
 * Keeping it off the measurer avoids another reflow.
 */
export class EmulatePrintPixelRatio {
	/** @type {import("../../fragmentation/flow-context.js").FlowContext|null} */
	context;
	#collectedRules = [];
	/** @type {string[]} */
	#defaultRules = [];
	/**
	 * Rule text by selector for every segment measured so far. Composed pages
	 * of earlier segments share the sheet.
	 *
	 * @type {Map<string, string>}
	 */
	#selectorRules = new Map();
	#defaultFont = { family: "serif", weight: "400", style: "normal", size: 16 };
	/** @type {CSSStyleSheet|null} */
	#normSheet = null;
	#enabled = false;

	/** @param {import("../../fragmentation/flow-context.js").FlowContext|null} [context] */
	constructor(context = null) {
		this.context = context;
	}

	init({ options: { emulatePrintPixelRatio = true, isPageBased = false } = {} }) {
		// Only Blink-based browsers need line-height normalization for print flows.
		this.#enabled =
			emulatePrintPixelRatio &&
			isPageBased &&
			typeof navigator !== "undefined" &&
			/\bChrome\//.test(navigator.userAgent);
	}

	resetRules() {
		this.#collectedRules = [];
		this.#defaultRules = [];
		this.#selectorRules.clear();
		this.#defaultFont = { family: "serif", weight: "400", style: "normal", size: 16 };
		this.#normSheet = null;
	}

	matchRule({ rule, wrappers }) {
		if (!this.#enabled) return;

		const s = rule.style;
		const hasFont =
			s.getPropertyValue("font-family") ||
			s.getPropertyValue("font-weight") ||
			s.getPropertyValue("font-style") ||
			s.getPropertyValue("font-size") ||
			s.getPropertyValue("font");

		if (!hasFont) return;

		const lh = s.getPropertyValue("line-height").trim();
		if (lh && lh !== "normal") return;

		const selector = rule.selectorText;

		if (BODY_HTML_RE.test(selector)) {
			if (s.fontFamily) this.#defaultFont.family = s.fontFamily;
			if (s.fontWeight) this.#defaultFont.weight = s.fontWeight;
			if (s.fontStyle) this.#defaultFont.style = s.fontStyle;
			if (s.fontSize) {
				const px = resolveFontSize(s.fontSize, this.#defaultFont.size);
				if (px) this.#defaultFont.size = px;
			}
			return;
		}

		this.#collectedRules.push({
			selector,
			wrappers: [...wrappers],
		});
	}

	afterMeasure({ root: contentRoot }) {
		if (!this.#enabled) return;

		if (devicePixelRatio === 1) return;

		setTargetDevicePixelRatio(1);

		const seen = new Set();

		const slotFontSize = parseFloat(getComputedStyle(contentRoot).fontSize) || 0;
		let defaultEl = null;
		for (const el of contentRoot.querySelectorAll("*")) {
			const cs = getComputedStyle(el);
			if (cs.lineHeight !== "normal") continue;
			if (parseFloat(cs.fontSize) !== slotFontSize) continue;
			defaultEl = el;
			break;
		}
		if (defaultEl) {
			const flooredLh = getLineHeight(defaultEl);
			const ratio = flooredLh / slotFontSize;
			this.#defaultRules = [
				`slot { line-height: ${ratio}; }`,
				`:scope { line-height: ${ratio}; }`,
			];
		}

		for (const { selector, wrappers } of this.#collectedRules) {
			if (seen.has(selector)) continue;
			seen.add(selector);

			let el;
			try {
				el = contentRoot.querySelector(selector);
			} catch {
				continue;
			}
			if (!el) continue;

			const cs = getComputedStyle(el);
			if (cs.lineHeight !== "normal") continue;

			const flooredLh = getLineHeight(el);
			const fontSize = parseFloat(cs.fontSize) || 16;
			const ratio = flooredLh / fontSize;

			let rule = `${matchFragmentIds(wrapInWhere(selector))} { line-height: ${ratio}; }`;

			for (let i = wrappers.length - 1; i >= 0; i--) {
				rule = `${wrappers[i]} { ${rule} }`;
			}
			this.#selectorRules.set(selector, rule);
		}

		const rules = [...this.#defaultRules];
		for (const selector of seen) {
			const rule = this.#selectorRules.get(selector);
			if (rule) rules.push(rule);
		}
		if (rules.length === 0) return;

		this.#normSheet ??= new CSSStyleSheet();
		this.#normSheet.replaceSync(`@media screen {\n${rules.join("\n")}\n}`);
		this.context?.setEngineSheet(this.#normSheet);
	}

	/**
	 * The normalization stylesheet produced by `afterMeasure()`, if any.
	 *
	 * @returns {CSSStyleSheet|null}
	 */
	getSheet() {
		return this.#normSheet;
	}
}
