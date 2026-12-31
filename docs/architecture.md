# Architecture

[Fragmenter](../src/fragmentation/fragmenter.js) manages the fragmentation
context. It resolves the space available on each page, column or region and
coordinates the handlers and any parallel flows. It builds the layout tree
once and resumes at the previous break token for each fragmentainer.

`fragmenter.flow()` returns the [FragmentedFlow](../src/fragmentation/fragmented-flow.js),
the content laid out across those fragmentainers. `flow.fragmentAt(i)` reads
one fragment and `flow.locate(element)` finds where an element appears.
`flow.continuation` gives the starting position for subsequent content.
Iterating the flow composes the selected fragments as `<fragment-container>` elements.

```text
Source DOM → Layout tree
                 ↓
              Layout ← Available space and incoming break token
                 ├──→ Break token for the next page
                 └──→ Fragment tree → Composition → <fragment-container>
```

When a paragraph spans two fragmentainers, its box splits into two fragments.
Composition creates a `<p>` in each fragmentainer.

## Layout tree

[LayoutNode](../src/layout/layout-node-base.js) is the base class for nodes
in the layout tree. An [ElementLayoutNode](../src/layout/element-layout-node.js)
wraps a source element and exposes its computed styles and children.

For a paragraph, the node groups the text and inline elements in an
[anonymous block box](../src/layout/anonymous-block-box.js).
The [block algorithm](../src/algorithms/block-container.js) handles the
paragraph's margins, borders and padding. The
[inline algorithm](../src/algorithms/inline-content.js) lays out the lines.

[ColumnFlow](../src/layout/column-flow.js) has no box of its own. It groups
the children of a multicolumn container so the block algorithm can lay them
out in each column.

## Measurement

A [ConstraintSpace](../src/fragmentation/constraint-space.js) specifies
the available inline and block sizes. For horizontal text, these are
the width and remaining height. The block offset gives the vertical
position within the page's content area.

[DOMMeasurer](../src/measurement/measure.js) places source content in an
offscreen `<content-measure>` element at the available width. The browser
wraps the text. The inline algorithm measures the lines to determine
how many fit.

A forced break or a named page on a top-level element splits the source
into segments, and the browser lays out one segment at a time. The measurer
finds these before the content is connected, when there is no computed
style to read. It matches the stylesheet rules against each top-level
element and cascades `break-before`, `break-after`, `page` and `display`
itself ([rule-cascade.js](../src/styles/rule-cascade.js)), with cascade
layers, nested rules, `!important` and the CSS-wide keywords. Some values
can't be known there: one that uses `var()`, or one from a rule inside
`@scope` or `@container`. An element with such a value starts no segment.
Layout reads its break properties from computed style once its segment is
connected.

The `measurer` option of `Fragmenter` takes another subclass of
[Measurer](../src/measurement/measurer.js), which builds the layout tree
and measures it without a browser layout. Such a flow returns fragments,
and composes fragmentainers only if the measurer's `getContentStyles()` returns sheets.

An `ElementLayoutNode` reads computed styles such as `display`, margins
and writing mode once per style epoch. A reflow starts a new epoch so
layout picks up style changes.

[StyleCache](../src/styles/style-cache.js) cuts the computed-style reads.
A selected non-inherited property that no measurement sheet declares takes
its initial value without a read. Siblings under one parent with the same
tag, class and `data-ref` can share one record of read values, snapshot
included, for the epoch. Selectors that can tell such siblings apart, such
as `:has()` or a sibling combinator the engine does not rewrite, turn
sharing off; an element carrying an attribute some selector matches on does
not share. An element with an inline style or a presentational attribute,
or one that hosts a shadow tree or is slotted into one, reads its own
values. A source that contains a `<style>` or `<link>` gets no cache. Every
restart of layout rebuilds the cache from the sheets as they stand.

Layout measures boxes on demand. Rearranging the measurement DOM, changing
the inline size, loading a resource or starting a reflow invalidates the
cached measurements.

`fragmenter.segment` gives the segment index for the next call to `next()`, or 0
for an unsegmented source. To batch DOM writes, append the accumulated pages
when the index changes and once more when iteration ends. The browser can
then lay out the inserted pages and the next segment together.

### Writing modes

Layout uses inline and block sizes, so vertical text runs through the same
algorithms. [flowAxes()](../src/layout/flow-axes.js) converts the browser's
rects into those sizes: in `vertical-rl` text, a line's block offset comes
from the right edge of its rect.

The writing mode set on `body` or `html` applies to the whole flow. Column and
region flows use the writing mode of the page they're attached to.

A vertical box inside horizontal text can't be split, so it moves to the next
page whole.

The first page of an RTL or `vertical-rl` book is a left page.

## Layout

Each layout algorithm implements `*layout()` as a generator. To lay out a child,
it yields a [LayoutRequest](../src/layout/layout-request.js) with the
child node, its constraint space and any incoming break token.

The [layout driver](../src/layout/layout-driver.js) selects and runs the
child's algorithm, then resumes the parent with the resulting fragment
and any break token. The parent collects the child fragments into a tree.

Grid and table layout yield one batch of requests per row.
Flex layout does the same per line for `row` and `row-reverse`.
The driver finishes each child and its descendants before the next sibling.

## Fragmentation

A [Fragment](../src/fragmentation/fragment.js) represents the portion of
a box on the current page. A [break token](../src/fragmentation/tokens.js)
records where layout resumes on the next page.

### Break selection

Block layout [scores possible breaks](../src/fragmentation/break-scoring.js)
by the [CSS constraints](css-fragmentation.md#unforced-breaks) they violate.
If an earlier break in a box scores lower than the break at overflow, the
box is laid out again up to the earlier break. The box around it scores the
result in the same way, so it can choose a break before the box instead.

In the [break scoring tests](../test/core/break-scoring.test.js), a
165px block leaves 35px on a 200px page. Only one 25px line of the
following paragraph fits.

- With `orphans: 1` and `widows: 1`, the first line stays on the page.
- With `orphans: 2` and `widows: 2`, one line would violate `orphans`.
  The retry moves the entire paragraph to page 2.

### Resuming layout

When the paragraph splits after one line, the `InlineBreakToken` records
the inline item index and text offset of the second line. Each enclosing
block stores its child's token in a `BlockBreakToken`. On page 2, layout
follows these tokens back to the paragraph and resumes at that offset.

### Parallel flows and columns

A [table row](../src/algorithms/table-row.js) keeps a token for each cell
so the cells can resume independently. In [multicolumn layout](../src/algorithms/multicol-container.js),
successive columns share a single flow. Each column passes its break
token to the next.

## Composition

[FragmentedFlow](../src/fragmentation/fragmented-flow.js)
resolves a [Fragmentainer](../src/fragmentation/fragmentainer.js) for each
selected index. It reads the previous fragmentainer's counter state and break
token to determine where this one starts.

[Fragment.forComposition()](../src/fragmentation/fragment.js) resolves the
boxes in the fragmentainer into a tree of
[CompositionNode](../src/fragmentation/composition-node.js) instances.
A whole box can clone its source subtree. A split box records its attributes
and children. For the split paragraph, each text fragment holds a range in
the source text node. The fragmentainer can now build its `<fragment-container>`
without reading the layout tree.

A clone on a page no longer has its source's siblings, so selectors such as
`li:first-child` or `h2 + p` would match by page position instead.
[StyleResolver](../src/measurement/passes/style-resolver.js) matches those selectors
on the whole source before measurement, stamps each match with a `data-ref`
token that the clones inherit, and edits the author rule's selector in
place so that the measured source and its clones match by token
([rewriteSiblingSelectors](../src/styles/sibling-selectors.js)). The rule's
declarations, layer and position are untouched, and the original selector
is written back when the flow is destroyed. A stylesheet producer can apply
the same rewrite to its CSS text ahead of time; the flow then only stamps.

Text that `::before` and `::after` generate from strings, `counter()`,
`counters()` and `var()` is written into the pages as text nodes. Other
content stays on the element's own pseudo: images, quotation marks,
`counter(page)`, and counter styles that the author defines or that are not
among the common predefined ones. So does a counter in a parallel flow, which
is laid out apart from the document's counters.

### Independent composition

During iteration, `fragmenter.next()` resolves one fragmentainer at a time
and calls `Fragmentainer.compose()` to build its container. Iterating over the result of
`fragmenter.flow()` uses the same composition step after layout has finished.
Both paths keep references to the source nodes.

Use `flow.toJSON()` to compose pages later, out of order or in another window.
It returns a plain object. `JSON.stringify(flow)` calls it automatically.
Both resolve the entire flow without creating containers or advancing the
iterator. After `fragmenter.reflow(1)`, iteration starts at the second page,
but the exported tree still includes the first page.

The tree replaces source references with indices in document order.
It includes the composite CSS, generated pseudos
and sibling matches once for the flow. The last two come from the measurer's
`getPreparedContent()`. An element that its layout tree made for a box without
a source is included when `isGenerated()` returns true for it.

```js
const fragmenter = new Fragmenter(content, { styles });
await fragmenter.preload();
const flow = fragmenter.flow();
const tree = flow.toJSON();
const source = fragmenter.contentRoot;
fragmenter.destroy();

const compositor = new Compositor(source, tree, { styles });
const last = compositor.compose(compositor.length - 1);
document.body.append(last);
```

A `DocumentFragment` passed to the constructor gives up its children during
measurement. Use `fragmenter.contentRoot` after `fragmenter.destroy()` or keep a separate
copy with the same nodes and text. An element passed to the constructor stays
in place and can be passed directly to the compositor.

[Compositor](../src/fragmentation/compositor.js) owns the tree's
records (`compositor.length`, `compositor.fragmentainers`), restores the fragment classes
for any requested index or record from that tree, and maps its clones to the
local source. Fragmentainers can be composed repeatedly and in any order, or iterated in
order with `for...of`. Call `compositor.destroy()` when they are no longer
displayed to release the sheets and source index.

`Compositor` matches each `static transferId` in the tree to a class in
[`Fragmenter.handlers`](handlers.md#registration). It creates fresh instances
in layout order, without a flow context or a call to `init()`. Use
`compositor.handlers.get(Header)` to access an instance. The compositor
calls `destroy()` on the instances it creates.

For export, handler `data` must be JSON-compatible. The compositor restores
`placed` as local source elements and calls `renderFragment()`, `afterRender()`
and `fragmentConnected()`. A parallel flow needs `compose()` on the handler
or on the flow returned by `getFlow()`.

To replace one handler for a preview, pass
`handlers: { header: new PreviewHeader() }` for the transfer ID `"header"`.
Other IDs still use the registered classes. A handler without a transfer ID
can only be supplied in an array with one entry per handler in layout order.
Use `null` to skip an entry. The caller owns any instances it passes in.

For detached parallel content, pass the same ordered list of roots to
`flow.toJSON({ additionalSources })` and the compositor.

If a handler changes the source in `prepareContent()`, the compositor needs
the same changes. Clone `fragmenter.contentRoot` before `fragmenter.destroy()`
runs each handler's `restoreContent()`, or apply the changes to the target source.

### Accessibility

A tagged PDF and a screen reader both follow the accessibility tree, where
a paragraph split over two pages would be two paragraphs. The compositor
numbers the fragments of a split element and joins them again:

```html
<p id="intro" aria-owns="intro~2">                    <!-- page 1 -->
<p id="intro~2" role="generic" aria-owns="intro~3">   <!-- page 2 -->
<p id="intro~3" role="generic">                       <!-- page 3 -->
```

- **Ids.** The first fragment keeps the author's `id`, so links lead to it.
  Fragment n has the same id followed by `~n`. An element without an `id` gets
  a generated one only where joining needs it. An author's id should not end
  in `~` and a number.
- **Joining.** Each fragment owns the next one through `aria-owns`. The first
  fragment of a list or table owns every item, row or row group that starts
  later instead, because those lose their role outside a list or table.
  [joinSplits](../src/fragmentation/split-elements.js) runs once per page, over
  the split boxes that were recorded while the page was built.
- **Selectors.** `StyleResolver` rewrites `#intro` to
  `:is(#intro, [id^="intro~"])`, so its styles apply to every fragment.
  A selector that tests for `[role]` matches by `data-ref` token, since a
  continuation has a role that its source does not.
- **Repeated content.** Repeated table headers and footers get `aria-hidden="true"` and
  are inert in print. A handler that shows the same content on several pages
  can call `hideRepeated(clone, number)`, which leaves the first showing alone.
  A box that only holds the place of a finished or spanning cell gets
  `role="generic"`.

Elements are not joined when they carry a `role` other than `list`, `table` or
`rowgroup`, can take focus, are hidden with `aria-hidden`, or belong to a
presentational table or list.

These cases are not handled:

- `#id` matches the first fragment only in an `@scope` prelude, in a `<style>`
  inside the content, and in a stylesheet that is not among the flow's
  `styles`.
- A continued list or table with its own border or background leaves an empty
  element in the PDF.
- A continuation composed without its first fragment, as with
  `flow({ start: 1 })`, has the `generic` role and nothing to join.

`next()` lays out and composes one page at a time. [Additional layout
passes](handlers.md#layout-passes) run after the last page is laid out and
before it is composed. A page composed earlier keeps its layout, except
that its generated text is updated to the settled values, and
`layoutChangedFrom` names the first one a pass replaced.

## Reflow

`reflow(fromIndex)` retains earlier fragments and resumes layout from the
preceding page's break token. Inserting or removing source nodes requires
a new layout tree. With `rebuild: true`, layout starts at the beginning
because the old tokens refer to nodes in the previous tree.
