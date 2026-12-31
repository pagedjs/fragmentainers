/**
 * Override rules for fragment split boundaries.
 *
 * When the compositor clones elements for fragmented output, the browser
 * re-applies first-fragment/last-fragment CSS incorrectly. These rules
 * neutralize properties that should only appear on the first or last
 * fragment of a split element.
 *
 * `OVERRIDES_TEXT` is the CSS string consumed by the composite scoped
 * sheet. `OVERRIDES` is the pre-built CSSStyleSheet for standalone
 * consumers that adopt it directly.
 *
 * Pattern from pagedjs (https://github.com/pagedjs/pagedjs).
 */

import { flowAxes } from "../layout/flow-axes.js";
import { resolveTypedAttrs } from "./typed-attr.js";

const FLOW_WRITING_MODES = ["horizontal-tb", "vertical-rl", "vertical-lr"];

/**
 * Margin truncation, slice offset and past-block-end rules for an orthogonal
 * box (`data-orthogonal`) in a flow of `writingMode`: its own logical sides
 * lie across the flow, so these name the flow's physical block sides. Inside
 * `@scope (fragment-container)` a selector without `:scope` only matches
 * below the container, which carries `data-block-flow` itself.
 *
 * @param {string} writingMode
 * @returns {string}
 */
function orthogonalRules(writingMode) {
	const axes = flowAxes(writingMode);
	const { blockStartSide: start, blockEndSide: end, isVertical } = axes;
	const size = isVertical ? "width" : "height";
	const box = `:scope[data-block-flow="${axes.blockFlow}"] [data-orthogonal]`;
	return `${box}[data-truncate-margin] { margin-${start}: unset !important; }
${box}[data-truncate-margin-end] { margin-${end}: unset !important; }
${box}[data-slice-offset] { margin-${start}: calc(attr(data-slice-offset px) * -1) !important; }
${box}[data-auto-inset] {
  ${start}: auto !important;
  ${end}: auto !important;
}
${box}[data-past-block-end] {
  ${size}: 0 !important;
  min-${size}: 0 !important;
  margin-${start}: 0 !important;
  margin-${end}: 0 !important;
  padding-${start}: 0 !important;
  padding-${end}: 0 !important;
  border-${start}: none !important;
  border-${end}: none !important;
  box-shadow: none !important;
}`;
}

/**
 * Clip rule for a slice of an absolutely positioned box, which has no wrapper.
 * `rect()` takes physical edges measured from the top left corner.
 *
 * @param {string} writingMode
 * @returns {string}
 */
function clipRule(writingMode) {
	const { blockFlow, blockStartSide } = flowAxes(writingMode);
	const start = "attr(data-slice-offset px, 0px)";
	const end = `(${start} + attr(data-clip-size px))`;
	const edges = {
		top: `${start} auto calc${end} auto`,
		left: `auto calc${end} auto ${start}`,
		right: `auto calc(100% - ${start}) auto calc(100% - ${end})`,
	}[blockStartSide];
	return `:scope[data-block-flow="${blockFlow}"] [data-clip-size] { clip-path: rect(${edges}) !important; }`;
}

const OVERRIDES_TEXT = resolveTypedAttrs(`
[data-split-from] {
  text-indent: unset !important;
  initial-letter: unset !important;
  counter-increment: unset !important;
  counter-set: unset !important;
}

/* An orthogonal box's logical edges do not lie at the break, and the slice
   that shows the box clips the edges that do. */
[data-split-from]:where(:not([data-orthogonal])) {
  margin-block-start: unset !important;
}

[data-split-from]:not([data-box-decoration-clone]):where(:not([data-orthogonal])) {
  padding-block-start: unset !important;
  border-block-start: none !important;
  border-start-start-radius: 0 !important;
  border-start-end-radius: 0 !important;
}

/* Suppress counter-reset on continuation fragments — but not on <ol>,
   where the start attribute controls the list-item counter scope and
   the compositor sets the correct continuation value. */
[data-split-from]:not(ol) {
  counter-reset: unset !important;
}

/* A box has one first formatted line (CSS Pseudo-Elements 4 §2.1). The value
   is "before-first-line" while only floats have come before the break. */
[data-split-from=""]::first-line {
  all: unset !important;
}

[data-split-from]::before {
  content: none !important;
}

/* WebKit ignores content on ::marker. The list-style shorthand would also
   reset the position that nested items inherit. */
li[data-split-from] {
  list-style-type: none !important;
  list-style-image: none !important;
}

/* An empty inside marker still counts toward the height of its line. */
[data-split-from]::marker {
  content: "" !important;
  font: inherit !important;
}

/* Margins adjoining a fragmentation break are truncated (CSS Fragmentation L3 §5.2). */
[data-truncate-margin]:where(:not([data-orthogonal])) {
  margin-block-start: unset !important;
}

[data-truncate-margin-end]:where(:not([data-orthogonal])) {
  margin-block-end: unset !important;
}

/* First fragments that continue (NOT the last) */

[data-split-to]:where(:not([data-orthogonal])) {
  margin-block-end: unset !important;
}

[data-split-to]:not([data-box-decoration-clone]):where(:not([data-orthogonal])) {
  padding-block-end: unset !important;
  border-block-end: none !important;
  border-end-start-radius: 0 !important;
  border-end-end-radius: 0 !important;
}

/* CSS Fragmentation §5.3: a split box fills the rest of its fragmentainer.
   Padding leaves the flex lines, grid tracks and table rows in it as they are. */
[data-split-to][data-block-end-fill] {
  padding-block-end: attr(data-block-end-fill px) !important;
}

/* As in Chromium, the cells of a split row are not aligned within its pieces. */
tr:is([data-split-from], [data-split-to]) > td,
tr:is([data-split-from], [data-split-to]) > th,
td:is([data-split-from], [data-split-to]),
th:is([data-split-from], [data-split-to]) {
  vertical-align: top !important;
}

[data-split-to]::after {
  content: unset !important;
}

/* The split box's last line here is not its last line: the compositor tags the
   deepest split element with the keyword resolved from text-align-last and
   text-align. Not gated on [data-split-to] — a box at its block-end carries
   the keyword while only its overflow continues. A keyword typed as
   <custom-ident> is reparsed against text-align-last. */
[data-align-last] {
  text-align-last: attr(data-align-last type(<custom-ident>)) !important;
}

/* Past its block-end a box has no extent and no decorations; what is built
   into it is overflow (CSS Fragmentation §2.1). The shadow is cast by a box
   that has no extent here. The outline is not: Chromium draws it around the
   zero-extent fragment, so it stays. */
[data-past-block-end]:where(:not([data-orthogonal])) {
  block-size: 0 !important;
  min-block-size: 0 !important;
  margin-block-start: 0 !important;
  margin-block-end: 0 !important;
  padding-block-start: 0 !important;
  padding-block-end: 0 !important;
  border-block-start: none !important;
  border-block-end: none !important;
  box-shadow: none !important;
}

/* A grid continuation numbers its rows from the first row present, so the
   rows left on earlier fragmentainers leave no empty tracks or gutters. */
[data-grid-row-start] {
  grid-row-start: attr(data-grid-row-start type(<integer>)) !important;
}

[data-grid-row-end] {
  grid-row-end: attr(data-grid-row-end type(<integer>)) !important;
}

/* What is left of a broken grid row does not need its whole track again. */
[data-split-from]:has(> [data-split-from]) {
  grid-template-rows: auto !important;
}

${FLOW_WRITING_MODES.map(orthogonalRules).join("\n\n")}

/* Materialized pseudo element suppression */

[data-split-from] > frag-pseudo[data-pseudo="before"] {
  display: none !important;
}

[data-split-to] > frag-pseudo[data-pseudo="after"] {
  display: none !important;
}

/* Style containment starts each fragmentainer at quote depth 0 (CSS Contain 2
   §3.3), and close-quote generates nothing there. A split box therefore opens
   and closes its quotation in every fragment, silently at the breaks. A q
   draws its own marks unless its pseudo is materialized. Out of flow, the
   empty pseudo takes no gap in a flex or grid container. */
[data-split-from]:is(q:not([data-frag-resolved-before]), [data-frag-resolved-before="quote"])::before,
[data-inline-split-from]:is(q:not([data-frag-resolved-before]), [data-frag-resolved-before="quote"])::before {
  all: unset !important;
  position: absolute !important;
  content: no-open-quote !important;
}

[data-split-to]:is(q:not([data-frag-resolved-after]), [data-frag-resolved-after="quote"])::after,
[data-inline-split-to]:is(q:not([data-frag-resolved-after]), [data-frag-resolved-after="quote"])::after {
  all: unset !important;
  position: absolute !important;
  content: no-close-quote !important;
}

/* A link inside a hidden clone, or an empty one, stays in a tagged PDF unless it is inert. */
@media print {
  [data-repeated],
  :any-link[data-past-block-end]:empty {
    interactivity: inert !important;
  }
}

/* The compositor wrote the text this content generates into the element. */
[data-frag-text]::before,
[data-frag-text]::after {
  content: none !important;
}

/* Per-fragment geometry. Attribute values are unitless CSS px. Kept after
   the split-edge margin rules: equal specificity, so source order lets the
   slice offset win over their margin-block-start. */

/* A table's specified height is a minimum for the whole table, not for each
   continuation fragment (CSS2 §17.5.3). A minimum that earlier fragments used
   up does not apply to the last one either. */
[data-table-continuation],
[data-past-minimum] {
  block-size: auto !important;
  min-block-size: 0 !important;
}

/* A fragment holds only some of the rows that size the columns. Fixed layout
   takes the widths from the columns (CSS2 §17.5.2.1). */
[data-table-inline-size] {
  table-layout: fixed !important;
  box-sizing: border-box !important;
  min-inline-size: 0 !important;
  max-inline-size: none !important;
  inline-size: attr(data-table-inline-size px) !important;
}

[data-table-column] {
  inline-size: attr(data-table-column px) !important;
}

/* A second header or footer group is part of the body, also on a page without the first. */
[data-table-body-group] {
  display: table-row-group !important;
}

/* An independently sized fragment: the value is the used CSS block size. */
[data-block-size] {
  min-block-size: 0 !important;
  max-block-size: none !important;
  block-size: attr(data-block-size px) !important;
}

/* The limits hold a flex item at the size too. */
[data-inline-size] {
  min-inline-size: attr(data-inline-size px) !important;
  max-inline-size: attr(data-inline-size px) !important;
  inline-size: attr(data-inline-size px) !important;
}

/* Children that a handler placed. CSS Layout API §2.1: they paint like inline
   blocks and z-index applies to them, as with grid items. They share a row that
   takes no space, so what the handler did not place still starts at the top. */
[data-places-children="grid"] {
  display: grid !important;
  grid: 0 / 100% !important;
  align-content: start !important;
  gap: 0 !important;
}

/* A table cell or a list item cannot be a grid, so floats stand in for the items. */
[data-places-children="flow"] {
  vertical-align: top !important;
}

:is(:scope[data-places-children], [data-places-children]) > [data-placed] {
  grid-area: 1 / 1 !important;
  place-self: start !important;
  order: 0 !important;
  float: inline-start !important;
}

:where([data-placed][data-block-slice]) > * {
  margin: 0 !important;
}

/* A logical margin would follow the child's own direction. */
${["top", "right", "bottom", "left"].map((side) => `:is(:scope[data-places-children], [data-places-children]) > [data-margin-${side}] { margin-${side}: attr(data-margin-${side} px) !important; }`).join("\n")}

/* A clipped slice: the wrapper shows this fragment's extent, and the clone
   is pulled up past what earlier fragments consumed. */
[data-block-slice] {
  min-block-size: 0 !important;
  block-size: attr(data-block-slice px) !important;
  overflow: hidden !important;
}

[data-slice-float] {
  float: attr(data-slice-float type(<custom-ident>)) !important;
}

[data-slice-offset]:where(:not([data-orthogonal])) {
  margin-block-start: calc(attr(data-slice-offset px) * -1) !important;
}

${FLOW_WRITING_MODES.map(clipRule).join("\n")}

/* An absolutely positioned box continues from the start of the fragmentainer,
   not from its insets again. */
[data-auto-inset]:where(:not([data-orthogonal])) {
  inset-block: auto !important;
}

/* Multicol: native columns off, each column a fixed-size flex item. */
[data-multicol-block-size] {
  min-block-size: 0 !important;
  max-block-size: none !important;
  block-size: attr(data-multicol-block-size px) !important;
  columns: auto !important;
  gap: 0 !important;
  column-fill: initial !important;
  display: flex !important;
  flex-wrap: nowrap !important;
  align-items: flex-start !important;
}

[data-multicol-rows] {
  flex-wrap: wrap !important;
  align-content: flex-start !important;
}

[data-column-row] {
  flex: 0 0 100% !important;
}

[data-column-block-size] {
  columns: auto !important;
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  inline-size: attr(data-column-inline-size px) !important;
  block-size: attr(data-column-block-size px) !important;
  flex-shrink: 0 !important;
}

[data-column-gap] {
  inline-size: attr(data-column-gap px) !important;
  flex-shrink: 0 !important;
}

/* The page-sized frame that holds the copy of a fixed box must not take
   clicks meant for the page. Zero specificity on the copy leaves an authored
   pointer-events in force. The copy carries its own attribute because a
   selector ending in "*" is tried against every composed element. */
[data-fixed-frame] {
  pointer-events: none !important;
}

:where([data-fixed-copy]) {
  pointer-events: auto;
}

/* The fragment-container host: the first fragmentainer's body margin
   offset from margin collapsing. */
:scope[data-body-margin-offset] {
  margin-block-start: attr(data-body-margin-offset px) !important;
}

`);

/**
 * Resets an author's `::first-letter` on continuations. Any such rule puts
 * the letter in a box of its own, and Chromium leaves a text node whose only
 * character went into that box out of a tagged PDF, so a flow installs it
 * only when some stylesheet styles first letters.
 */
const FIRST_LETTER_OVERRIDES_TEXT = `
[data-split-from]::first-letter {
  color: unset !important;
  font-size: unset !important;
  font-weight: unset !important;
  font-family: unset !important;
  line-height: unset !important;
  float: unset !important;
  padding: unset !important;
  margin: unset !important;
}
`;

const OVERRIDES = new CSSStyleSheet();
OVERRIDES.replaceSync(FIRST_LETTER_OVERRIDES_TEXT + OVERRIDES_TEXT);

export { FIRST_LETTER_OVERRIDES_TEXT, OVERRIDES, OVERRIDES_TEXT };
