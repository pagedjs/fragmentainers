# Layout handlers

A layout handler customizes how the engine measures source content, allocates
space on a page or builds the output DOM. Each handler overrides the
`LayoutHandler` hooks for the stages it needs.

The built-in [RepeatedTableHeader](../src/handlers/repeated-header.js)
uses `beforeChildren()` to lay out the header before the remaining rows
on each continuation page. The header's height reduces the space available
for rows. A handler that only adds attributes to the finished page can use
`afterCompose()`.

## Registration

`Fragmenter.handlers` is the global handler registry: an ordered list of
handler classes shared by all flows. Register a `LayoutHandler` subclass before constructing the flows
that use it. Existing flows retain their original list.

`PageNumber` sets `data-page-number` on each `<fragment-container>`.
Numbering starts at 1, includes blank pages and persists across page ranges.

```js
import { Fragmenter, LayoutHandler } from "@pagedjs/fragmentainers";

class PageNumber extends LayoutHandler {
	afterCompose(element) {
		element.dataset.pageNumber = element.fragmentIndex + 1;
	}
}

Fragmenter.handlers.push(PageNumber);
```

The [registry](../src/handlers/registry.js) ignores duplicate classes.
A subclass of a registered handler replaces its parent at the same
position in the execution order. [Default handlers](../src/handlers/catalog.js)
are registered automatically. Assign `[...defaultHandlers]` from
`@pagedjs/fragmentainers/handlers.js` to restore the default list.

## Initialization

At layout initialization, each flow creates its own handler instances and
calls `init(options, context)` on each one. `options` includes the constructor
options and `isPageBased`. Use `context.flow` to access the owning
`Fragmenter` and `context.cloneMap.get(clone)` to look up the source
element for a registered clone.

## Measurement

- **CSS rules.** Clear state in `resetRules()` before each stylesheet traversal.
  Collect selectors in `matchRule(rule, context)`. `context.wrappers` contains
  the enclosing grouping rules. Add measurement rules in `appendRules()`.
- **Source DOM.** `prepareContent()` runs before the source enters the
  measurement DOM. Use selectors or inline styles to identify elements.
  [FixedPosition](../src/handlers/fixed-position.js) uses
  [`markPersistent()`](../src/markers.js) to include top-level fixed
  elements in every measurement segment.
- **Geometry.** Size auxiliary containers in `applyConstraintSpace()`.
  Write to the measurement DOM in `beforeMeasurement()` and read geometry
  in `afterMeasurementSetup()` to avoid forcing additional browser layouts.

## Space reservations

`layout()` runs before the main content. Return `reservedBlockStart` and
`reservedBlockEnd` to reduce the space available to the main flow.
Return `true` from `claim(node)` for children the handler lays out separately.

For additional space based on the placed content, return
`{ reservedBlockEnd }` from `afterContentLayout()`. A change in the total
reservation triggers another layout pass for that fragmentainer.

Both hooks can also return an `afterRender(element, contentStyles)` callback.
The callback runs after the fragmentainer's content is appended to the
`<fragment-container>`.

## Layout passes

Call `context.flow.registerLayoutPass(maxPasses)` from `matchRule()` to
request additional passes over the whole document. A flow with a pass
budget completes layout before composing any element.

`afterLayoutPass(context)` runs when layout reaches the end of the flow.
`context.locate(element)` returns the fragmentainer indexes that contain
a source element. Return `{ invalidate: [element] }` to lay out those
fragmentainers again or `{ rebuild: true }` to rebuild the layout tree.
`beforeLayoutPass({ pass, fromIndex })` runs before each additional pass.

Passes continue until no handler reports a change. When the budget is
exhausted, return `{ accept: true }` from `onPassLimit()` to keep the
current layout. Otherwise the flow throws `LayoutPassLimitError`.

## Parallel flows

A [FragmentFlow](../src/fragmentation/fragment-flow.js) lays out a
separate queue of content in each fragmentainer. Create one in `init()`
with the flow context and return it from `getFlow()`.

`extractFlowChildren()` runs after the main content of each fragmentainer.
Return the layout nodes to add to the queue. The flow fills up to
`getFlowCap()` and reserves the size from `getFlowReservation()` at the
block end. If the queued content does not fit, return a main-flow extent
that ends before its anchor from `getFlowBreak()`.

`composeFlowFragment(wrapper, fragment, inputBreakToken)` adds the flow's
content after the main content. Unfinished content continues in the next
fragmentainer.

## Composition

`afterCompose(element, fragment)` runs once per generated element, including
blank pages. The element already contains the output of any `afterRender`
callbacks.

[LayoutHandler](../src/handlers/handler.js) defines the hook signatures
and the interface for handler-managed flows.
