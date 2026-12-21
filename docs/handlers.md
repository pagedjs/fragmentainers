# Layout handlers

A layout handler customizes how the engine measures source content, allocates
space on a page or builds the output DOM. Each handler overrides the
`LayoutHandler` hooks for the stages it needs. Every hook receives one object
of named values, so a handler destructures only what it reads.

The built-in [RepeatedTableHeader](../src/handlers/repeated-header.js)
uses `beforeChildren()` to lay out the header before the remaining rows
on each continuation page. The header's height reduces the space available
for rows. A handler that only adds attributes to the finished page can use
`afterCompose()`.

## Registration

`Fragmenter.handlers` is the global handler registry: an ordered list of
handler classes shared by all flows. Register a `LayoutHandler` subclass
before constructing the flows that use it. Existing flows retain their
original list.

`PageNumber` sets `data-page-number` on each `<fragment-container>`.
Numbering starts at 1, includes blank pages and persists across page ranges.

```js
import { Fragmenter, LayoutHandler } from "@pagedjs/fragmentainers";

class PageNumber extends LayoutHandler {
	afterCompose({ element }) {
		element.dataset.pageNumber = element.fragmentIndex + 1;
	}
}

Fragmenter.handlers.push(PageNumber);
```

Every registered class runs, in registration order. A subclass and its
parent both run when both are registered. Registering the same class twice
throws a `TypeError` naming it. `flow.handlers.get(Cls)` returns the
instance of exactly that class, or `null`.
[Default handlers](../src/handlers/catalog.js) are registered automatically.
Assign `[...defaultHandlers]` from `@pagedjs/fragmentainers/handlers.js` to
restore the default list.

## Initialization

At layout initialization, each flow constructs its own handler instances
with `new Cls(context)` and then calls `init({ options })`. `this.context`
is available from the constructor onward. `options` includes the
constructor options and `isPageBased`.

- `context.flow` is the owning `Fragmenter`.
- `context.cloneMap.get(clone)` returns the source element for a
  registered clone.
- `context.styles` holds the processed stylesheets from `appendRules()`
  onward. Each rule processing assigns a new array, so compare identities
  to detect a change.
- `context.sourceOrder` indexes the source in document order. See
  [Source order and anchored breaks](#source-order-and-anchored-breaks).
- `context.registerLayoutPass(maxPasses)` requests document passes.

A handler that declares a constructor forwards the context:

```js
import { FragmentFlow } from "@pagedjs/fragmentainers/fragmentation.js";
import { LayoutHandler } from "@pagedjs/fragmentainers";

class Sidenotes extends LayoutHandler {
	#flow;

	constructor(context) {
		super(context);
		this.#flow = new FragmentFlow(context);
	}

	getFlow() {
		return this.#flow;
	}
}
```

A structural rebuild destroys the instances and constructs fresh ones with
the same context.

## Measurement

- **CSS rules.** Clear state in `resetRules()` before each stylesheet
  traversal. Collect selectors in `matchRule({ rule, wrappers })`, where
  `wrappers` contains the enclosing grouping rules. Add measurement rules
  in `appendRules({ rules })`.
- **Source DOM.** `prepareContent({ content })` runs before the source
  enters the measurement DOM. Use selectors or inline styles to identify
  elements. [FixedPosition](../src/handlers/fixed-position.js) uses
  [`markPersistent()`](../src/markers.js) to include top-level fixed
  elements in every measurement segment.
- **Restoration.** `restoreContent({ content })` undoes what
  `prepareContent()` changed. It runs once per preparation, in reverse
  registration order, after measurement has reassembled the source: before
  a rebuild and at `destroy()`. Restore a moved node where it now is and
  leave a node the author deleted alone.
- **Geometry.** Size auxiliary containers in
  `applyConstraintSpace({ constraintSpace })`. Write to the measurement DOM
  in `beforeMeasurement({ root, segment, pass })` and read geometry in
  `afterMeasurement({ root, segment, pass })` to avoid forcing additional
  browser layouts. Layout caches measurements as it reaches each box.
  Keep the measurement DOM and adopted sheets unchanged during the read
  phase and subsequent fragmentation.
- **Release.** `releaseMeasurement()` runs when the flow disconnects its
  measurement DOM: on completion, an early exit, a failed settlement, before
  a rebuild and at `destroy()`. Disconnect auxiliary measurement containers here; keep
  prepared state, since a reflow reattaches the same nodes.

```js
class SourceLabels extends LayoutHandler {
	#labelled = [];

	prepareContent({ content }) {
		for (const heading of content.querySelectorAll("h2:not([data-label])")) {
			heading.dataset.label = heading.textContent.trim();
			this.#labelled.push(heading);
		}
	}

	restoreContent() {
		for (const heading of this.#labelled) delete heading.dataset.label;
		this.#labelled = [];
	}
}
```

## Space reservations

`beforeContentLayout({ rootNode, constraintSpace, breakToken, layoutChild })`
runs before the main content of each fragmentainer. Return
`reservedBlockStart` and `reservedBlockEnd` to reduce the space available
to the main flow, or `null` for no reservation. Omitted amounts are zero;
negative or non-finite amounts throw a `RangeError` naming the handler,
hook and field. Amounts are CSS pixels.

Return `true` from `claim({ node })` for children the handler lays out
separately. The first truthy result skips the child.

For additional space based on the placed content, return
`{ reservedBlockEnd }` from
`afterContentLayout({ fragment, constraintSpace, breakToken })`. A change in
the total reservation retries that fragmentainer. `breakToken` is the
incoming token; read the outgoing one from `fragment.breakToken`.

Both hooks can also return a `compose({ element, fragment, contentStyles })`
callback. Callbacks from a retried attempt are discarded.

```js
class Footer extends LayoutHandler {
	beforeContentLayout() {
		const height = 32;
		return {
			reservedBlockEnd: height,
			compose({ element }) {
				const footer = document.createElement("footer");
				footer.textContent = `Page ${element.fragmentIndex + 1}`;
				footer.style.cssText = `
					position: absolute;
					inset-inline: 0;
					inset-block-end: 0;
					height: ${height}px;
				`;
				element.style.position = "relative";
				element.append(footer);
			},
		};
	}
}
```

## Layout passes

Call `this.context.registerLayoutPass(maxPasses)` from `matchRule()` to
request additional passes over the whole document. Iteration still hands
out each fragmentainer as it is laid out. The passes run when layout
reaches the end of the flow, before the last element is composed.

`afterLayoutPass({ pass, fromIndex, fragments, locate })` runs when layout
reaches the end of the flow. `locate(element)` returns the fragmentainer
indexes that contain a source element. Return `{ invalidate: [element] }` to
lay out those fragmentainers again or `{ rebuild: true }` to rebuild the
layout tree. `beforeLayoutPass({ pass, fromIndex })` runs before each
additional pass.

Passes continue until no handler reports a change. A rebuild ends
settlement: the fresh handlers lay out once, and a further rebuild request
throws `LayoutPassLimitError`. When the budget is exhausted, each handler
that still invalidates is asked `onPassLimit()`; return `{ accept: true }`
to keep the current layout. The flow throws `LayoutPassLimitError` naming
the handlers that did not accept, and iteration ends there.

Elements yielded before the passes ran keep the layout they were
composed from. `flow.layoutChangedFrom` is the index of the first one that
a pass laid out differently, or `null`. A change that moves no break
counts, such as a box or a parallel flow that grew. Compose the
replacements with `flow({ start, stop })`, whose range counts from the
flow's first fragmentainer. A pass that changes a value and no size
replaces no layout, so publish such a value where the composed elements
read it live, for example a custom property on their container. `flow()`
and `reflow()` return after the passes, so their elements are final.

## Completion

`afterLayout({ fragments, locate })` runs once per settled layout, after
measurement is released and before the last element is composed. A reflow
runs it again; reading a range with `flow({ start })` does not.

`beforeComposition({ fromIndex, indexOffset, fragments, locate })` runs
before elements are composed. `locate()` returns absolute fragmentainer
indexes, including the retained prefix on reflow.

## Parallel flows

A [FragmentFlow](../src/fragmentation/fragment-flow.js) lays out a
separate queue of content in each fragmentainer. Create one from the
handler's context and return it from `getFlow()`.

`extractFlowChildren({ fragment, breakToken, cap })` runs after the main
content of each fragmentainer. Return `{ children, pushForward }` with the
layout nodes to add to the queue. The flow fills up to
`getFlowCap({ constraintSpace, continuationOnly })` and reserves the size
from `getFlowReservation({ fragment })` at the block end. If the queued
content does not fit, `getFlowAnchor({ node })` names its source anchor and
`getFlowBreak({ fragment, anchor, breakToken })` returns a main-flow extent
that ends before it.

`composeFlowFragment({ element, fragment, breakToken })` adds the flow's
content after the main content. Unfinished content continues in the next
fragmentainer.

## Source order and anchored breaks

Segmented measurement detaches later segments, so `compareDocumentPosition`
cannot order nodes across them. `context.sourceOrder` is indexed after every
handler's `prepareContent()` and again at the start of each public reflow.
A node inserted later, such as a `<frag-pseudo>`, takes the position of the
nearest indexed node before it in tree order.

`sourceOrder.boundary(breakToken)` returns `null` for a null token, or the
point where layout resumes: `boundary.node` is the source node there and
`boundary.isAtOrAfter(node)` reports whether a node starts at or after it.
An ancestor of the resume point started before it.

An empty inline element has no text for a break offset to fall before or
after, so the boundary places it where the browser's line breaker renders
it. At a soft wrap it stays at the end of the line before the break. It
starts the line after the break when that line begins at a forced line
break, or when it is the first thing in an inline whose content begins
after the break. The composed fragments and `locate()` follow the same
rule. An element whose only content is generated (`::before` or `::after`)
is a box of its own and wraps like any other content.

Parallel flows each resume at their own point: the cells of a table row, the
items of a flex line or grid row, and the content laid out beside a box whose
overflow continues. `isAtOrAfter(node)` answers by the flow that holds the
node, so a cell that finished is before the boundary while a cell ahead of it
in source order continues. `boundary.node` is the resume point of the first
unfinished flow. Flex lines and grid rows are ordered by their source
position: with `order` or out-of-order grid placement the boundary follows
the source, not the layout.

`findBreakBefore({ fragment, anchor, breakToken, boundary })`, from
`@pagedjs/fragmentainers/fragmentation.js`, returns the main-flow extent
that ends before the line (`"line"`) or block (`"block"`) holding an inline
anchor. It reuses the fragment's line extents and keeps the paragraph's
widows and orphans. It returns a positive extent in CSS pixels, zero when
no earlier break can progress, or `null` when the anchor is not in the
fragment. It measures the live measurement DOM, so call it during layout.

```js
import { findBreakBefore } from "@pagedjs/fragmentainers/fragmentation.js";
import { LayoutHandler } from "@pagedjs/fragmentainers";

class AnchoredContent extends LayoutHandler {
	containsAnchor(anchor, input, output) {
		const { sourceOrder } = this.context;
		const start = sourceOrder.boundary(input);
		const end = sourceOrder.boundary(output);
		return (!start || start.isAtOrAfter(anchor)) && !end?.isAtOrAfter(anchor);
	}

	getFlowBreak({ fragment, anchor, breakToken }) {
		return findBreakBefore({ fragment, anchor, breakToken, boundary: "line" }) ?? 0;
	}
}
```

## Composition

`afterCompose({ element, fragment })` runs once per generated element,
including blank pages. The element already contains the main content,
`compose` callbacks in registration order and parallel flow content.

[LayoutHandler](../src/handlers/handler.js) defines the hook signatures
and the interface for handler-managed flows.

## Migrating from positional hooks

| Before | After |
| --- | --- |
| `init(options, context)` | `constructor(context)` sets `this.context`; `init({ options })` |
| `matchRule(rule, { wrappers })` | `matchRule({ rule, wrappers })` |
| `appendRules(rules)` | `appendRules({ rules })` |
| `prepareContent(content)` | `prepareContent({ content })`, undone in `restoreContent({ content })` |
| `applyConstraintSpace(constraintSpace)` | `applyConstraintSpace({ constraintSpace })` |
| `beforeMeasurement(root)` | `beforeMeasurement({ root, segment, pass })` |
| `afterMeasurementSetup(root, { pass, segment })` | `afterMeasurement({ root, segment, pass })` |
| `layout(rootNode, constraintSpace, breakToken, layoutChild)` | `beforeContentLayout({ rootNode, constraintSpace, breakToken, layoutChild })` |
| `claim(node)` | `claim({ node })` |
| `beforeChildren(node, constraintSpace, breakToken)` | `beforeChildren({ node, constraintSpace, breakToken })` |
| `afterContentLayout(fragment, constraintSpace, inputBreakToken)` | `afterContentLayout({ fragment, constraintSpace, breakToken })` |
| `afterRender(element, contentStyles)` result | `compose({ element, fragment, contentStyles })` result |
| `afterCompose(element, fragment)` | `afterCompose({ element, fragment })` |
| `context.flow.registerLayoutPass()`, `Fragmenter#registerLayoutPass()` | `this.context.registerLayoutPass()` |
| `prepareFragmentainer(constraintSpace, constraints)` | `prepareFragmentainer({ constraintSpace, constraints })` |
| `getFlowCap(constraintSpace, { continuationOnly })` | `getFlowCap({ constraintSpace, continuationOnly })` |
| `extractFlowChildren(fragment, inputBreakToken, cap)` | `extractFlowChildren({ fragment, breakToken, cap })` |
| `getFlowAnchor(node)` | `getFlowAnchor({ node })` |
| `getFlowBreak(fragment, anchor, inputBreakToken)` | `getFlowBreak({ fragment, anchor, breakToken })` |
| `getFlowLayoutSpace(constraintSpace, cap)` | `getFlowLayoutSpace({ constraintSpace, cap })` |
| `getFlowReservation(fragment)` | `getFlowReservation({ fragment })` |
| `composeFlowFragment(wrapper, fragment, inputBreakToken)` | `composeFlowFragment({ element, fragment, breakToken })` |
| `resolveHandlerClasses()` | Removed: the registered list is used as is |
| A handler's own source-order index | `this.context.sourceOrder` |

New hooks: `restoreContent()`, `releaseMeasurement()` and `afterLayout()`.
