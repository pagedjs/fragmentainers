# CSS fragmentation

A *fragmentainer* is a page, column or region that contains part of a
fragmented flow. A *fragment* is the portion of a box in one fragmentainer.
[CSS Fragmentation §2](https://www.w3.org/TR/css-break-3/#fragmentation-model)

## Breakpoints

Breakpoint classes describe locations in the box tree.
[CSS Fragmentation §4.1](https://www.w3.org/TR/css-break-3/#possible-breaks)

| Class | Example location |
| --- | --- |
| A | Between in-flow block siblings |
| B | Between line boxes in a block container |
| C | In a nonzero gap between a block container's content edge and its first child's margin edge |

## Unforced breaks

An unforced break prevents content from overflowing a fragmentainer.
`break-before` and `break-after` control breaks at a box's boundaries.
`break-inside` controls breaks within the box.

```css
h2 { break-after: avoid; }
p { orphans: 2; widows: 2; }
```

`break-after: avoid` discourages a break immediately after the heading.
For a split paragraph, `orphans: 2` requires at least two lines before
the break and `widows: 2` requires at least two lines after it.
A paragraph with too few lines for both keeps its `orphans`, as in
Blink: three lines with room for two split into two and one.

If no permitted break prevents overflow, CSS relaxes `orphans` and
`widows` first, then the break avoidance rules.
[CSS Fragmentation §§4.4–4.5](https://www.w3.org/TR/css-break-3/#unforced-breaks)

A break that leaves a table's caption without a row of the table's body
counts as violating break avoidance, so the table moves to the next
fragmentainer when an earlier breakpoint allows it.

### Break avoidance in block layout

| Engine | Break decision | Source |
| --- | --- | --- |
| Fragmentainers | Penalizes internal breaks that violate `break-inside: avoid`. [Retries layout](architecture.md#break-selection) if an earlier break has a lower score. | [`applyBreakInsideAvoid`](../src/fragmentation/break-scoring.js) |
| Blink | Reduces the appeal of an internal break that violates `break-inside`. Retains earlier candidates for a retry. | [`CalculateBreakAppealInside`](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/layout/fragmentation_utils.cc), [`EarlyBreak`](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/layout/early_break.h) |
| Gecko | Can request a break before the block if splitting it would violate `break-inside: avoid`. | [`ShouldAvoidBreakInside`](https://github.com/mozilla-firefox/firefox/blob/main/layout/generic/nsBlockFrame.cpp) |
| WebKit | Moves an unsplittable child to the next page if it fits there but exceeds the remaining space. | [`adjustForUnsplittableChild`](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/rendering/RenderBlockFlow.cpp) |

## Forced breaks and page sides

```css
.chapter { break-before: right; }
@page :blank { margin: 0; }
```

A forced break overrides avoidance at the same boundary.
`break-before: right` starts the chapter on a right-hand page.
An intervening blank left-hand page matches both `:left` and `:blank`.
[CSS Fragmentation §4.3](https://www.w3.org/TR/css-break-3/#forced-breaks) ·
[CSS Paged Media §4.2](https://www.w3.org/TR/css-page-3/#page-selectors) ·
[Blank page tests](../test/atpage/blank-pages.test.js)

## Named pages

```css
@page { size: A4; margin: 2cm; }
@page plate { size: A4 landscape; }
.map { page: plate; }
```

A change in the used `page` value forces a page break between adjacent
blocks. Consecutive `.map` blocks can share a page. The named rule
overrides the page size and the general rule supplies the 2cm margins.
[CSS Paged Media §4.4](https://www.w3.org/TR/css-page-3/#cascading-and-page-context) ·
[§8.1](https://www.w3.org/TR/css-page-3/#using-named-pages) ·
[Page resolver](../src/resolvers/page-resolver.js)

## Margins, borders and padding

An unforced break between blocks truncates both adjoining margins to zero.
A forced break truncates the preceding margin and preserves the following
margin. [CSS Fragmentation §5.2](https://www.w3.org/TR/css-break-3/#break-margins)

A box that continues on the next page fills the rest of the page it leaves, so
its background and side borders run to the page end. The added size counts
towards the box's `height`, `min-height` and `max-height`. A box that reaches its
`height` or `max-height` this way ends there, with its end border and padding,
and the rest of its content overflows onto the next page.
[CSS Fragmentation §5.3](https://www.w3.org/TR/css-break-3/#box-splitting)

`box-decoration-break: slice` omits borders, padding and rounded corners at the split.
`clone` repeats them on each fragment, reducing the space available for
content. [CSS Fragmentation §5.4](https://www.w3.org/TR/css-break-3/#break-decoration) ·
[Block layout](../src/algorithms/block-container.js) ·
[Border and padding reftest](../specs/fragmentation/border-padding-overflow.html)

## Repeating table groups

Table headers and footers with `break-inside: avoid`, the default for `thead`
and `tfoot`, repeat on each page when they take up at most a quarter of it.
Set `break-inside: auto` to turn this off.
[CSS Tables §6.2](https://drafts.csswg.org/css-tables-3/#repeated-headers)

## Parallel flows

Cells in a table row fragment independently. A forced break in one cell
allows adjacent cells to continue on the same page. Items in a flex row
or grid row can also fragment independently.
[CSS Fragmentation §2.1](https://www.w3.org/TR/css-break-3/#parallel-flows) ·
[Parallel flow layout](architecture.md#parallel-flows-and-columns)
