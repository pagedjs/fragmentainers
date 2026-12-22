# Layout handlers

A layout handler customizes how the engine measures source content, allocates
space on a page, or builds the output DOM. Each handler overrides the
`LayoutHandler` hooks for the stages it needs. Every hook receives one object
of named values, so a handler destructures only what it reads.

The built-in [RepeatedTableHeader](../src/handlers/repeated-header.js)
uses `beforeChildren()` to lay out the header before the remaining rows
on each continuation page. A handler that only annotates composed pages can
use `afterCompose()`.

## Registration

`Fragmenter.handlers` is the global `HandlerList` of handler classes shared
by all flows. Assigning an array to `Fragmenter.handlers` wraps it in a
`HandlerList`, so `.register()` and `.unregister()` remain available.

```js
import { Fragmenter, LayoutHandler } from "@pagedjs/fragmentainers";
import { RepeatedTableHeader } from "@pagedjs/fragmentainers/handlers.js";

class PageNumber extends LayoutHandler {
	afterCompose({ element }) {
		element.dataset.pageNumber = element.fragmentIndex + 1;
	}
}

Fragmenter.handlers.register(PageNumber);
Fragmenter.handlers.register(MyHeader, { before: RepeatedTableHeader });
Fragmenter.handlers.unregister(MyHeader);
```

To customize handlers for a single flow without mutating global state, pass
`options.handlers`:

- An **array** appends to a copy of `Fragmenter.handlers`.
- A **function** receives a mutable `HandlerList` copy and returns the list
  to use (supporting `register({ before, after, replace })`, `unregister`,
  or `() => []`).

```js
const flow = new Fragmenter(content, {
	handlers: [PageNumber],
});

const custom = new Fragmenter(content, {
	handlers: (list) => list.register(MyHeader, { replace: RepeatedTableHeader }),
});
```

Every registered class runs in registration order. Registering the same class
twice throws a `TypeError`. `flow.handlers.get(Cls)` returns the instance of
exactly that class, or `null`.
[Default handlers](../src/handlers/catalog.js) (`RepeatedTableHeader`,
`FixedPosition`) are registered automatically. Engine plumbing passes
(`BodyRewriter`, `WritingModes`, `StyleResolver`, `PseudoElements`,
`EmulatePrintPixelRatio`) run internally around user handlers and are not
part of `Fragmenter.handlers`.

## Initialization and `FlowContext`

Each flow constructs fresh handler instances with `new Cls(context)` and then
calls `init({ options })`. `this.context` is available from the constructor
onward. `options` includes the constructor options and `isPageBased`.

- `context.flow` is the owning `Fragmenter`.
- `context.cloneMap.get(clone)` returns the source element for a registered clone.
- `context.styles` holds the processed stylesheets from `appendRules()` onward.
- `context.addStyleSheet(sheet)` adds a `CSSStyleSheet` to this flow's
  composite `@scope (fragment-container)` stylesheet. The composite holds a
  copy, so call it again after changing the sheet.
  `context.removeStyleSheet(sheet)` takes it out. Both take effect when the
  next fragmentainer is composed.
- `context.setLiveProperty(name, value)` sets (or removes when `value` is
  `null`/`undefined`) an inline custom property on every live
  `<fragment-container>` owned by this flow, avoiding cross-flow collisions
  and document-wide style recalcs.
- `context.sourceOrder` indexes the source in document order. See
  [Source order and anchored breaks](#source-order-and-anchored-breaks).
- `context.registerLayoutPass(maxPasses)` requests document settlement passes.

A structural rebuild destroys the instances, restores source content, clears
`FlowContext` extra sheets and live properties, and constructs fresh instances
with the same context.

## Source stamps

Handlers that mutate the source DOM during `prepareContent()` or
`beforeMeasure()` can record reversible edits on the lazy `this.stamps`
(`SourceStamps`) helper:

- `this.stamps.setStyle(element, property, value, priority)` — returns `true`
  when the value changed; removes empty `style` attributes on restore.
- `this.stamps.setAttribute(element, name, value)`
- `this.stamps.replaceNode(original, replacement)`
- `this.stamps.trackInserted(node)`

On rebuild or `destroy()`, handlers unwind in reverse registration order:
`restoreContent({ content })` runs first, then `this.stamps.restore(content)`
unwinds recorded mutations LIFO while respecting author edits made since.

## Setup and measurement

- **CSS rules.** Inspect each leaf rule in `matchRule({ rule, wrappers })`.
  Push CSS rule text in `appendRules({ rules })`. Internal style passes
  (including `PseudoElements`) run after `appendRules()`, so rules emitted
  by handlers are automatically processed.
- **Source DOM.** `prepareContent({ content })` runs before segmentation.
  `StyleResolver` runs before user `prepareContent()` so sibling selectors
  survive node relocation; `WritingModes` runs after. Use
  [`markPersistent()`](../src/markers.js) or
  `this.stamps.setAttribute(el, "data-frag-persistent", owner)` for top-level
  elements that must stay present in every measurement segment.
- **Measure.** Write to the measurement DOM in
  `beforeMeasure({ root, segment, pass })` and read geometry/computed style
  in `afterMeasure({ root, segment, pass })`. Keeping writes before the
  single layout reflow avoids extra browser layouts.
- **Restoration.** `restoreContent({ content })` undoes edits not tracked by
  `this.stamps`.

## Fragment layout and deferral

The fragment layout hooks separate pure layout data from DOM composition. In
all of them `node` is the box being laid out and `child` is a box inside it.

- **`beforeFragmentLayout({ node, constraintSpace, constraints, breakToken, breakData, layoutChild })`**
  runs before the main flow on every non-blank fragmentainer. Return
  `{ reserved?, data?, breakData?, hasPending? }`, or `null`.
- **`beforeChildren({ node, constraintSpace, breakToken })`**
  returns `{ child, constraintSpace?, isRepeated? }` or `null`. All non-null
  descriptors are collected in registration order; omitting `constraintSpace`
  defaults to unfragmented at the container's inline size.
- **`claimChild({ child, constraintSpace, breakToken })`**
  removes a block child from normal flow when it returns `true`. The first
  handler to claim a child gets it. `constraintSpace` is the child's own:
  `availableBlockSize` is the room left at its position and
  `blockOffsetInFragmentainer` is that position. The content of a parallel
  flow is not offered.
- **`afterFragmentLayout({ fragment, claims, data, constraintSpace, constraints, breakToken, layoutChild })`**
  receives the attempt's `claims`, as
  `{ child, containerEdges, constraintSpace, breakToken }` records, and
  `beforeFragmentLayout`'s `data`. It returns the same shape as
  `beforeFragmentLayout()`. A field it omits keeps the value from
  `beforeFragmentLayout()`.

A claim's `containerEdges` is the border and padding of the box that contained
the child, `{ inlineStart, inlineEnd, blockStart, blockEnd }` in CSS pixels.
`node.edges` gives the same for a node.
`child.styleMap.get(name)` reads a computed value, or `null` when there is none.

`constraints` is what the resolver returned for the fragmentainer. For a page it
is a `PageConstraints`, with `pageIndex`, `namedPage`, `isLeft`, `isRight`,
`margins` and more; for a region it is a `RegionConstraints`, with `regionIndex`
and `element`. It is `null` when the flow has no resolver, as with a fixed
`width` and `height`. Composition hooks read it from `fragment.constraints`.

`breakToken` is where the fragmentainer resumes. In `beforeFragmentLayout()` and
`afterFragmentLayout()` it is `null` at the start of the flow, and its
`isComplete` is `true` once the main content is finished and the page only holds
a parallel flow or pending handler content.

`reserved: { blockStart?, blockEnd? }` keeps space clear at the edges of the
fragmentainer. The reservations of all handlers are summed, and a changed total
lays the fragmentainer out again. Main content is composed below the block-start
total, so a handler places its own content there with absolute positioning.
When the total fills the fragmentainer, main content waits for the next one.

`layoutChild(child, constraintSpace, breakToken = null)` lays out a box without
placing it and returns `{ fragment, breakToken }`. Pass the returned token back
to lay out the next part. It records no claims. The calling handler is not
offered the boxes inside `child`; other handlers are.

`data` belongs to one fragmentainer: `composeFragment()` receives it. `breakData`
is passed on to `beforeFragmentLayout()` of the next fragmentainer, across blank
pages too. When neither hook returns any, the next fragmentainer receives none.
Neither value asks for more pages. `hasPending: true` does, once the main content
is finished. The engine compares both with `Object.is()` to decide which
fragmentainers to lay out or compose again, so return the same object when
nothing changed.

Layout stops with a console warning after five fragmentainers in a row without
progress. A fragmentainer makes progress when it places main or parallel-flow
content, or when a handler that was pending returns `data` for it and a
`breakData` whose contents changed. A rebuilt array or plain object with the same
contents is not a change.

A handler that defers claimed boxes keeps its queue in `breakData`:

```js
class DeferredFloats extends LayoutHandler {
	beforeFragmentLayout({ breakData: queue = [] }) {
		return { data: queue };
	}

	claimChild({ child }) {
		return child.element?.hasAttribute("data-float") ?? false;
	}

	afterFragmentLayout({ claims, data }) {
		const [placed, ...queue] = [...data, ...claims.map(({ child }) => child)];
		return {
			data: placed,
			breakData: queue.length > 0 ? queue : undefined,
			hasPending: queue.length > 0,
		};
	}

	composeFragment({ element, data: placed }) {
		if (placed) element.append(placed.element.cloneNode(true));
	}
}
```

## Layout passes

Call `this.context.registerLayoutPass(maxPasses)` from `matchRule()` to
request settlement passes over the whole document.

`afterPass({ pass, fromIndex, indexOffset, fragments, locate })` runs when layout reaches
the end of the flow. Return `{ invalidate: [element] }` to re-lay matching
fragmentainers or `{ rebuild: true }` to rebuild from source. When the pass
budget is exhausted, invalidating handlers receive `onPassLimit(...)`; return
`{ accept: true }` to accept the layout, or let the flow throw
`LayoutPassLimitError`.

`afterLayout({ fragments, indexOffset, locate })` fires once per settled completion cycle,
before the last streamed page (or first `flow()`/`reflow()` page) is composed.

## Composition

`beforeComposition({ fromIndex, indexOffset, fragments, locate })` runs once
before a context composes its first fragmentainer.

On each non-blank fragmentainer, after main content is appended, the engine runs:
1. `composeFragment({ element, fragment, claims, data })` for each handler in
   registration order.
2. `flow.compose({ element, fragment, breakToken })` for each active parallel
   flow fragment.

`afterCompose({ element, fragment })` runs on every `<fragment-container>`,
including blank pages. A page whose layout a pass leaves unchanged is not
composed again, so a handler that writes changing values here corrects earlier
pages itself.

## Parallel flows

A [FragmentFlow](../src/fragmentation/fragment-flow.js) lays out a separate
queue of content in each fragmentainer. Return it from `getFlow()` on your
`LayoutHandler`. Provide its 9 domain hooks either as a delegate object passed
to `new FragmentFlow(this.context, hooks)` (keeping private state in the
handler) or by subclassing `FragmentFlow`:

- `prepareFragmentainer({ constraintSpace, constraints })` — sizes auxiliary
  measurers; receives `constraints: null` during setup, then the same
  `constraints` as the fragment layout hooks before each fragmentainer.
- `releaseMeasurement()` — disconnects auxiliary measurement containers.
- `getMaxBlockSize({ constraintSpace, breakToken })` — maximum outer block size
  (default `Infinity`). `breakToken` is the main flow's incoming token.
- `extractChildren({ fragment, breakToken, maxBlockSize })` — returns
  `{ children, pushForward }`.
- `getLayoutSpace({ constraintSpace, maxBlockSize })` — content space inside the
  outer reservation.
- `getAnchor({ child })` — source anchor for a rejected child.
- `getBreak({ fragment, anchor, breakToken })` — main-flow extent ending
  before an anchor, or `null`.
- `getReservation({ fragment })` — outer block size including decorations
  (default `fragment.blockSize`).
- `compose({ element, fragment, breakToken })` — appends the parallel flow's
  DOM to `<fragment-container>`.

## Source order and anchored breaks

Segmented measurement detaches later segments, so `compareDocumentPosition`
cannot order nodes across them. `context.sourceOrder` is indexed after every
handler's `prepareContent()` and again at the start of each public reflow.

`sourceOrder.boundary(breakToken)` returns `null` for a null token, or the
point where layout resumes (`boundary.node` and `boundary.isAtOrAfter(node)`).

`findBreakBefore({ fragment, anchor, breakToken, boundary })`, from
`@pagedjs/fragmentainers/fragmentation.js`, returns the main-flow extent
that ends before the line (`"line"`) or block (`"block"`) holding an inline
anchor. It measures the live measurement DOM, so call it during layout.

[LayoutHandler](../src/handlers/handler.js) defines the full 19-hook contract
and [FragmentFlow](../src/fragmentation/fragment-flow.js) defines the
parallel-flow contract.
