/**
 * UA stylesheet defaults restoring `body { margin: 8px }` for the
 * body stand-in. UA rules aren't reachable through document.styleSheets,
 * so the engine restates them.
 *
 * `UA_DEFAULTS` adopts on `<content-measure>`'s shadow; targets the
 * `slot` and `:host` body/html stand-ins.
 *
 * `UA_DEFAULTS_HOST_TEXT` concatenates into the document-level scoped
 * sheet; targets `:scope` (the fragment-container host).
 */

const UA_DEFAULTS = new CSSStyleSheet();
UA_DEFAULTS.replaceSync(`
  @layer fragmentainers-ua {
    :host {
      block-size: 100%;
    }
    slot {
      margin: 8px;
    }
    :host(fragment-container:not([data-first])) > slot {
      margin-block-start: 0 !important;
    }
    :host(fragment-container:not([data-last])) > slot {
      margin-block-end: 0 !important;
    }
  }
  `);

// Chromium applies this UA rule only in print media. Layout also runs on screen.
const TABLE_DEFAULTS = new CSSStyleSheet();
TABLE_DEFAULTS.replaceSync(`
  @layer fragmentainers-ua {
    :where(thead, tfoot) { break-inside: avoid; }
  }
`);

const UA_DEFAULTS_HOST_TEXT = `
:scope { margin: 8px; }
:scope:not([data-first]) { margin-block-start: 0 !important; }
:scope:not([data-last])  { margin-block-end:   0 !important; }
:scope[data-body-slice-start] { padding-block-start: 0 !important; border-block-start: none !important; }
:scope[data-body-slice-end]   { padding-block-end:   0 !important; border-block-end:   none !important; }
:scope[data-before-body] { padding: 0 !important; border: none !important; }
`;

/**
 * Elements the UA stylesheet hides outright. `noscript` is among them because
 * the engine runs with scripting enabled.
 *
 * HTML §15.3.1 "Hidden elements".
 */
const UA_DISPLAY_NONE = new Set([
	"area", "base", "basefont", "datalist", "head", "link", "meta", "noembed",
	"noframes", "noscript", "param", "rp", "script", "style", "template", "title",
]);

/**
 * The display value the UA stylesheet gives an element. Needed for content
 * measured off the document, where `getComputedStyle` is unavailable and UA
 * rules are not reachable through `document.styleSheets`; a caller seeds the
 * cascade with this, so any author or inline declaration replaces it.
 *
 * Covers the hidden elements of HTML §15.3.1, closed dialogs and popovers,
 * and the two column displays of §15.3.9 (tables). Everything else is left at
 * its initial value. The `hidden` attribute is not a UA rule here: see
 * `hiddenDisplay()`.
 *
 * @param {Element} el - The element to classify.
 * @returns {string|null} A CSS display value, or null when the UA sheet sets none.
 */
export function uaDisplay(el) {
	const tag = el.tagName.toLowerCase();
	if (UA_DISPLAY_NONE.has(tag)) return "none";
	if (el.matches("dialog:not([open]), [popover]:not(dialog[open])")) return "none";
	if (tag === "col") return "table-column";
	if (tag === "colgroup") return "table-column-group";
	return null;
}

/**
 * The display value the `hidden` attribute gives an element. Blink maps the
 * attribute to a presentational hint, which cascades in the author origin
 * below every layer (CSS Cascade 5 §6.5): `revert` discards it with the rest
 * of the author origin, and `revert-layer` falls back to it.
 *
 * @param {Element} el - The element to classify.
 * @returns {string|null} `"none"`, or null without the attribute.
 */
export function hiddenDisplay(el) {
	return el.hasAttribute("hidden") ? "none" : null;
}

export { TABLE_DEFAULTS, UA_DEFAULTS, UA_DEFAULTS_HOST_TEXT };
