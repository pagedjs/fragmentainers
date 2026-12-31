# Layout handlers

A layout handler customizes how the engine measures source content, allocates
space on a page, or builds the output DOM. Each handler overrides the
`LayoutHandler` hooks for the stages it needs. Every hook receives one object
of named values, so a handler destructures only what it reads.

| Stage | Hooks | Runs |
| --- | --- | --- |
| Setup | `init`, `matchRule`, `appendRules`, `prepareContent` | Before measurement, and again after a rebuild |
| Measurement | `beforeMeasure`, `afterMeasure` | Each time a segment is measured |
| Fragment layout | `beforeLayout`, `layoutNode`, `discardLayout`, `afterLayout` | On each non-blank fragmentainer |
| Layout passes | `afterLayoutPass`, `onPassLimit`, `afterFlow` | When layout reaches the end of the flow |
| Resolution | `resolveFragmentainerData` | In fragmentainer order before composition, including skipped ones |
| Rendering | `renderFragment`, `afterRender` | As each `<fragment-container>` is created |
| Connection | `fragmentConnected` | When a `<fragment-container>` enters the document |
| Cleanup | `restoreContent`, `destroy` | On rebuild and `destroy()` |

## Registration

`Fragmenter.handlers` is the global `HandlerList` of handler classes shared
by all flows. Assigning an array to `Fragmenter.handlers` wraps it in a
`HandlerList`, so `.register()` and `.unregister()` remain available.

```js
import { Fragmenter, LayoutHandler } from "@pagedjs/fragmentainers";

class Header extends LayoutHandler {}

class PageNumber extends LayoutHandler {
	static transferId = "page-number";

	afterRender({ element }) {
		element.dataset.pageNumber = element.fragmentIndex + 1;
	}
}

Fragmenter.handlers.register(Header);
Fragmenter.handlers.register(PageNumber, { before: Header });
Fragmenter.handlers.unregister(PageNumber);
```

To customize handlers for a single flow without mutating global state, pass
`options.handlers`:

- An **array** appends to a copy of `Fragmenter.handlers`.
- A **function** receives a mutable `HandlerList` copy and returns the list
  to use (supporting `register({ before, after, replace })`, `unregister`,
  or `() => []`).

```js
class MyHeader extends Header {}

const fragmenter = new Fragmenter(content, {
	handlers: [PageNumber],
});

const customFragmenter = new Fragmenter(content, {
	handlers: (list) => list.register(MyHeader, { replace: Header }),
});
```

Every registered class runs in registration order. `register()` keeps one entry
per class. A flow whose list names a class twice, such as an `options.handlers`
array that repeats a global handler, throws a `TypeError`.
`fragmenter.handlers.get(Cls)` returns the instance of exactly that class, or `null`
when it is not registered or layout has not started.

The engine's own passes run around these handlers and are not part of
`Fragmenter.handlers`.

For [independent composition](architecture.md#independent-composition),
give each handler that renders output a unique `static transferId`, as in
`PageNumber` above. The compositor uses the same registrations. If you
compose in another window, load the registration module in that window too.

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
- `context.registerPrivateCounter(name)` names a counter that is only shown by
  the elements the handler sets it on. A layout pass that changes its value then
  leaves later fragmentainers as they are.

A structural rebuild destroys the instances, restores source content, clears
`FlowContext` extra sheets, live properties and private counters, and constructs
fresh instances with the same context.

## Source stamps

Handlers that mutate the source DOM during `prepareContent()` or
`beforeMeasure()` can record reversible edits on the lazy `this.stamps`
(`SourceStamps`) helper:

- `this.stamps.setStyle(element, property, value, priority)` — returns `true`
  when the value changed; removes empty `style` attributes on restore.
- `this.stamps.setAttribute(element, name, value)`
- `this.stamps.replaceNode(original, replacement)`
- `this.stamps.trackInserted(node)`

On rebuild or `destroy()`, handlers unwind in reverse registration order. Each
handler's `restoreContent({ content })` undoes edits it did not stamp, then
`this.stamps.restore(content)` unwinds recorded mutations LIFO while respecting
author edits made since.

## Setup and measurement

- **CSS rules.** Inspect each leaf rule in `matchRule({ rule, wrappers })`.
  Push CSS rule text in `appendRules({ rules })`. The engine's style
  passes run after `appendRules()`, so rules emitted by handlers are
  automatically processed.
- **Source DOM.** `prepareContent({ content })` runs before segmentation.
  Sibling selectors are matched before it, so they survive node relocation. Use
  [`markPersistent()`](../src/markers.js) or
  `this.stamps.setAttribute(el, "data-frag-persistent", owner)` for top-level
  elements that must stay present in every measurement segment.
- **Measure.** Write to the measurement DOM in
  `beforeMeasure({ root, segment, pass })` and read geometry/computed style
  in `afterMeasure({ root, segment, pass })`. Keeping writes before the
  single layout reflow avoids extra browser layouts.

## Fragment layout and deferral

The fragment layout hooks separate pure layout data from DOM composition.
`node` is the node being laid out.

### Hooks

- **`beforeLayout({ node, constraintSpace, constraints, breakToken, breakData })`**
  runs before the main flow on every non-blank fragmentainer. Return
  `{ reserved?, data?, breakData?, hasPending?, placed? }`, or `null`.
- **`layoutNode({ node, children, constraintSpace, breakToken, isRoot, layout })`**
  runs for the root and every node laid out on its own. Return nothing to leave
  the node alone, or `{ fragment, breakToken }` to change its layout. See
  [Laying out a node](#laying-out-a-node).
- **`discardLayout({ node })`** runs when a layout the handler was passed is not
  used. See [Tracking removed nodes](#tracking-removed-nodes).
- **`afterLayout({ fragment, data, constraintSpace, constraints, breakToken })`**
  receives `beforeLayout`'s `data`. It returns the same shape as
  `beforeLayout()`. Its `reserved` is added to the one from
  `beforeLayout()`. Any other field it omits or
  returns as `undefined` keeps the value from there.

  Return `{ relayout: true }` to have the fragmentainer measured and laid out again,
  up to three times.

These hooks run again on each attempt, for example when a reservation changes.
`beforeLayout()` runs again only when the fragmentainer starts over.

`node.edges` gives the border and padding on each side in CSS pixels.
`inline` is `inlineStart + inlineEnd` and `block` is `blockStart + blockEnd`.

`node.styleMap.get(name)` reads a computed value, or `null` when there is none.

`constraints` is what the resolver returned for the fragmentainer. For a page it
is a `PageConstraints`, with `pageIndex`, `namedPage`, `isLeft`, `isRight`,
`margins` and more; for a region it is a `RegionConstraints`, with `regionIndex`
and `element`. It is `null` when the flow has no resolver, as with a fixed
`width` and `height`. Composition hooks read it from `fragmentainer.constraints`,
which has only a `contentArea` when there is no resolver.

`breakToken` is where the fragmentainer resumes. In `beforeLayout()` and
`afterLayout()` it is `null` at the start of the flow, and its
`isComplete` is `true` once the main content is finished and the page only holds
a parallel flow or pending handler content.

`beforeLayout()`, `layoutNode()` and `afterLayout()` can be generators. One that
yields nothing can be a plain method. In a generator,
`yield node.layoutNextFragment(constraintSpace, breakToken = null)` returns a
`Fragment` without placing it. Yield an array of them to receive an array
of fragments. `constraintSpace` can be a plain object, and a node measured with
one is not split unless you pass `blockFragmentationType`.

In `layoutNode()`, a child with an automatic width shrinks to fit
`availableInlineSize`, and its percentage widths resolve against it.
`fixedInlineSize` and `fixedBlockSize` set its border-box size instead.
Percentage heights resolve against `availableBlockSize`. Set `percentageInlineSize`
or `percentageBlockSize` to resolve percentages against another size. `data` is
passed to the handler that lays the child out, which can set `data` on the
fragment it returns.

`constraintSpace.fixedInlineSize` and `constraintSpace.fixedBlockSize` are the
border-box size of the node that `layoutNode()` received (`fixedInlineSize` is
`null` on the root, and `fixedBlockSize` is `null` when the height depends on
the content).

`constraintSpace.forChild({ fixedInlineSize: 150 })` gives a child a width of
150px and keeps the remaining space on the page. It clears both fixed sizes
before applying the child's overrides. Spreading the space received by
`layoutNode()` or passing it to `new ConstraintSpace()` also omits both sizes.

`yield node.intrinsicSizes()` returns `{ minContentSize, maxContentSize }` for
an element node, and throws a `TypeError` for an anonymous text box.

When `layoutNode()` measures a child of its node, handlers are called for the
child and everything in it, as when the engine lays it out. The fragment is `null`
for a child that a handler removed. `children` leaves out absolutely positioned
and fixed boxes, which the engine places itself. A child that a handler moves is
laid out anyway. When it measures the node itself, they are called only for what is
in it. Handlers are not called for nodes measured in `beforeLayout()` or
`afterLayout()`, or after `yield layout()`.

To resume layout, yield the method again on the same node with the new constraint
space and `fragment.breakToken`. A `null` token means the node is complete.
See [`LayoutChild.layoutNextFragment()` in the CSS Layout API](https://drafts.css-houdini.org/css-layout-api-1/#dom-layoutchild-layoutnextfragment).

### Laying out a node

In `layoutNode()`, use `yield layout()` to inspect the node's normal layout.
Return the result as is or with your changes. To arrange children yourself,
measure each child with `yield child.layoutNextFragment(space)`. This leaves
the fragment unplaced. Set the offsets on the fragments and return
`{ childFragments, autoBlockSize }` to place them and size the parent.

| Return | Result |
| --- | --- |
| nothing | The next handler or the engine lays out the node. Only valid before `yield layout()` |
| `{ autoBlockSize, childFragments, data }` | The node is placed at this size with these children |
| the same with a `breakToken` | This part is placed here, and the rest on the next page |
| `{ fragment }` | The node keeps the fragment and its break token from `yield layout()` or `yield node.layoutNextFragment()` |
| `{ fragment, breakToken }` | The supplied token overrides the fragment's token. Pass `null` to end the box here |
| `{ fragment: null, breakToken }` | The node moves to the next page, and the content after it fills the space |
| `REMOVED` | The node is taken out of the flow, and the handler places it |

`breakToken` can be a plain `{ childBreakTokens, data }`. The hook receives both
again in the `breakToken` for the next fragmentainer.

Handlers run in registration order, and the first to return a result decides.

A node that a handler moves is placed anyway when the page would be empty without
it. The page is laid out again to do so, and the hook is called again for its nodes.

Some nodes are not passed to the hook: lines of text, inline elements, the content
of parallel flows, and anything inside a node laid out whole, such as one with
`break-inside: avoid`. The engine itself takes `position: fixed` boxes out
of the flow and draws them on every page, so handlers are not offered them.

### Moving a node to the next page

This handler moves a figure that does not fit. The content after it fills the
space:

```js
import { LayoutHandler } from "@pagedjs/fragmentainers";
import { BlockBreakToken } from "@pagedjs/fragmentainers/fragmentation.js";

class FigureToNextPage extends LayoutHandler {
	layoutNode({ node, constraintSpace }) {
		if (node.element?.localName !== "figure") return;
		// First on the page: the next page has no more room.
		if (constraintSpace.isAtFragmentainerStart) return;
		if (node.blockSize <= constraintSpace.availableBlockSize) return;
		return { fragment: null, breakToken: BlockBreakToken.createBreakBefore(node) };
	}
}
```

### Changing the space for a node

```js
const { fragment, breakToken } = yield layout({ constraintSpace });
```

- `constraintSpace`: the space to lay the node out in. Leave it out to use the
  space it already has. Its `fixedInlineSize` sets the border-box width of an
  element, and the content wraps to it.
- `fragment` and `breakToken`: the result, to return from `layoutNode()`.

`layout()` can be called once, must be yielded on its own (not in an array), and
ends the hook at the `yield` when the container breaks before the box.

This handler keeps 20px free below each blockquote that reaches the end of the
page:

```js
*layoutNode({ node, constraintSpace, layout }) {
	if (node.element?.localName !== "blockquote") return;
	const availableBlockSize = constraintSpace.availableBlockSize - 20;
	return yield layout({ constraintSpace: new ConstraintSpace({ ...constraintSpace, availableBlockSize }) });
}
```

This handler halves the width of a `.half-width` container. The engine wraps
its contents at that width and handles page breaks.

```js
*layoutNode({ node, constraintSpace, layout }) {
	if (!node.element?.matches(".half-width")) return;
	const fixedInlineSize = constraintSpace.fixedInlineSize / 2;
	return yield layout({ constraintSpace: new ConstraintSpace({ ...constraintSpace, fixedInlineSize }) });
}
```

### Setting the size of a node

```js
return { autoBlockSize, childFragments, data, breakToken };
```

- `autoBlockSize`: the size of the content in the block direction, with the border
  and padding. It defaults to 0. The CSS `height`, `min-height` and `max-height` of the node apply to it.
- `blockSize`: an exact size to use instead of `autoBlockSize`.
- `inlineSize`: the size in the inline direction, which is the width in horizontal
  text. Leave it out to keep the measured size. To wrap content at a new width,
  pass `fixedInlineSize` when requesting layout.

All are border-box sizes in CSS pixels. To read the final size before you return,
make the [`FragmentResult`](https://drafts.css-houdini.org/css-layout-api-1/#fragmentresult)
yourself. It takes the node first, and the `breakToken` the hook received last:

```js
const result = new FragmentResult(node, { autoBlockSize, childFragments }, breakToken);
console.log(result.blockSize);
return result;
```

To place children, pass their fragments from `layoutNextFragment()` as
`childFragments`, and set `inlineOffset` and `blockOffset` on each. Offsets start at the
border edges of the node and are 0 by default. Each child must be an element, so
anonymous text boxes cannot be placed.

This handler scales down an image to fit the page:

```js
layoutNode({ node, constraintSpace }) {
	const scale = constraintSpace.availableBlockSize / node.blockSize;
	if (node.element?.localName !== "img" || scale >= 1 || scale < 0.5) return;
	return { blockSize: node.blockSize * scale, inlineSize: node.inlineSize * scale };
}
```

### Tracking removed nodes

A handler that places the nodes it removed keeps them in a list:

```js
class Asides extends LayoutHandler {
	#removed = [];

	layoutNode({ node, breakToken, isRoot }) {
		// The root comes first each time a page is laid out.
		if (isRoot) this.#removed = [];
		if (node.element?.localName !== "aside") return;
		// A complete node was removed on an earlier page.
		if (!breakToken?.isComplete) this.#removed.push(node);
		return REMOVED;
	}

	discardLayout({ node }) {
		this.#removed = this.#removed.filter((removed) => !node.element?.contains(removed.element));
	}
}
```

A list item has an aside inside it. The aside is removed, then the list item turns
out not to fit and moves to the next page. `discardLayout()` is called with the
list item, so the handler can drop the aside from this page's list.

### Reserving space

`reserved: { blockStart?, blockEnd? }` keeps space clear at the edges of the
fragmentainer. The reservations of all handlers are summed, and a changed total
lays the fragmentainer out again. Main content is composed below the block-start
total, so a handler places its own content there with absolute positioning.
When the total fills the fragmentainer, main content waits for the next one.

### Passing data between fragmentainers

`data` belongs to one fragmentainer: `renderFragment()` receives it. `breakData`
is passed on to `beforeLayout()` of the next fragmentainer, across blank
pages too. When neither hook returns any, the next fragmentainer receives none.
Neither value asks for more pages. `hasPending: true` does, once the main content
is finished. The engine compares both with `Object.is()` to decide which
fragmentainers to lay out or compose again, so return the same object when
nothing changed.

Layout stops with a console warning after five fragmentainers in a row that
place nothing new. A pending handler makes progress when the contents of
`breakData` change and it returns either `data` or a nonempty `placed` list.

`placed` lists the source elements a handler renders on the fragmentainer, so that
`locate()` finds them and everything inside them there. Either layout hook
can return `{ placed: [note] }` without `data`.

### Example

A handler that defers removed nodes keeps its queue in `breakData`. This one
places nodes with `--float-reference: page` at the block-end edge of the page and
ignores their margins. A node that does not fit moves to the next page.

```js
class BottomFloats extends LayoutHandler {
	#removed = [];

	beforeLayout({ breakData: queue = [] }) {
		return { data: queue };
	}

	layoutNode({ node, constraintSpace, isRoot }) {
		if (isRoot) this.#removed = [];
		if (node.getCustomProperty("float-reference") !== "page") return;
		this.#removed.push({ node, constraintSpace });
		return REMOVED;
	}

	discardLayout({ node }) {
		this.#removed = this.#removed.filter((removed) => !node.element?.contains(removed.node.element));
	}

	*afterLayout({ data: queue, constraintSpace }) {
		const pageSize = constraintSpace.fragmentainerBlockSize;
		const fragments = yield this.#removed.map(({ node }) => node.layoutNextFragment(constraintSpace));
		const added = this.#removed.map(({ node, constraintSpace: space }, index) => ({
			child: node,
			blockSize: fragments[index].blockSize,
			room: pageSize - space.blockOffsetInFragmentainer,
		}));

		const placed = [];
		const waiting = [];
		let blockEnd = 0;
		for (const float of [...queue, ...added]) {
			// The first queued float is placed even when it fills the page.
			const fits = float === queue[0] || blockEnd + float.blockSize < float.room;
			if (fits && waiting.length === 0) {
				placed.push({ child: float.child, offset: blockEnd });
				blockEnd += float.blockSize;
			} else {
				waiting.push({ ...float, room: pageSize });
			}
		}

		return {
			reserved: { blockEnd },
			data: placed,
			placed: placed.map(({ child }) => child.element),
			breakData: waiting.length > 0 ? waiting : undefined,
			hasPending: waiting.length > 0,
		};
	}

	renderFragment({ element, data: placed }) {
		for (const { child, offset } of placed) {
			const float = child.element.cloneNode(true);
			float.style.position = "absolute";
			float.style.insetInline = "0";
			float.style.insetBlockEnd = `${offset}px`;
			element.append(float);
		}
	}
}
```

## Layout passes

Call `this.context.registerLayoutPass(maxPasses)` from `matchRule()` to
request settlement passes over the whole document.

`afterLayoutPass({ pass, fromIndex, indexOffset, fragments, locate })` runs when layout reaches
the end of the flow, if any handler registered a pass. Return `{ invalidate: [element] }` to re-lay matching
fragmentainers or `{ rebuild: true }` to rebuild from source. When the pass
budget is exhausted, invalidating handlers receive `onPassLimit(...)`; return
`{ accept: true }` to accept the layout, or let the flow throw
`LayoutPassLimitError`. Asking for a second rebuild throws it too.

`afterFlow({ fragments, indexOffset, locate })` fires once per settled completion cycle,
before the last streamed page (or first `flow()`/`reflow()` page) is composed.

By default, a handler that implements `resolveFragmentainerData()` or `renderFragment()`
marks the fragmentainers it invalidates for recomposition. If it updates them
in place in `afterFlow()`, return `{ invalidate, recompose: false }` from
`afterLayoutPass()`. The engine still reports changes to layout or placement
through `layoutChangedFrom`.

## Rendering

`resolveFragmentainerData({ fragment, previous, fragmentainer, data, placed })` receives the
layout fragment, the preceding layout fragment or `null`, and the
`Fragmentainer` before its content is resolved. Its `content`, `fixedBoxes` and
`flowFragments` are `null`; the content can be read from `fragment`.
It can return `{ data, placed }` to update the render
placement (omitted keys keep their layout values). Returning `null` keeps the
layout placement. `breakData` and `hasPending` stay with layout.

Resolution includes blank fragmentainers. When a range starts partway through the
flow, earlier ones are resolved in order without building their containers.
A new range or reflow can resolve a fragmentainer again. When iteration
resumes after `flow.toJSON()`, the engine resolves the preceding fragmentainers
again to restore running values. Use the absolute `fragmentainer.index` when
carrying a value from one to the next.

Stylesheets and live properties set during resolution apply to the container
being composed. `flow.toJSON()` saves the shared styles after resolving all
fragmentainers. For a value specific to one page, return it in `data` and
apply it to the element in `renderFragment()`.

For export, `data` can contain strings, finite numbers, booleans, `null`,
arrays and plain objects. Use `resolveFragmentainerData()` to convert a
`Map` to an array of entries or move source elements into `placed`.
`flow.toJSON()` throws a `TypeError` for unsupported values. Live iteration
can use the original values.

On each non-blank fragmentainer, after main content is appended, the engine runs:
1. `renderFragment({ element, fragmentainer, data })` for each handler in
   registration order.
2. `flow.compose({ element, fragment, cloneMap })` for each active parallel
   flow fragment. `fragment.build(cloneMap)` returns its content.

`afterRender({ element, fragmentainer })` runs on every `<fragment-container>`,
including blank pages. A page whose layout a pass leaves unchanged is not
rendered again, so a handler that writes changing values here corrects earlier
pages itself.

`fragmentainer` is the resolved [Fragmentainer](../src/fragmentation/fragmentainer.js),
which holds what it shows. Render hooks also receive `data`, `placed` and
the flow's `cloneMap`. Parallel `compose()` receives its `CompositionNode`
as `fragment`.

`fragmentConnected({ element, fragmentainer })` runs the first time a `<fragment-container>`
enters the document, including blank pages. The element has its rendered size here,
so a handler can measure it or draw into it. Changes made here do not affect layout.

## Parallel flows

A [ParallelFlow](../src/fragmentation/parallel-flow.js) lays out content
such as footnotes alongside the main flow. Each fragmentainer takes as much
of the queue as fits. The rest carries over to the next fragmentainer.

Return the flow from your handler's `getFlow()` method. To keep the state
in the handler, pass its hooks to `new ParallelFlow(this.context, hooks)`.
You can also define the hooks on a subclass of `ParallelFlow`.

`prepareFragmentainer()` runs before each fragmentainer is laid out. After each
main-flow attempt, `getMaxBlockSize()` limits the flow, `extractChildren()`
returns the content to queue, `getLayoutSpace()` sizes it and `getReservation()`
says how much of the fragmentainer it takes. A changed reservation lays the
fragmentainer out again. When a queued child has to move whole to the next
fragmentainer, `getAnchor()` and `getBreak()` choose where to end the main flow
so that its anchor moves too. `compose()` appends the result to the
`<fragment-container>`, and `releaseMeasurement()` disconnects auxiliary
measurement containers.

## Source order and anchored breaks

Segmented measurement detaches later segments, so `compareDocumentPosition`
cannot order nodes across them. `context.sourceOrder` is indexed after every
handler's `prepareContent()` and again at the start of each public reflow.

`sourceOrder.boundary(breakToken)` returns `null` for a null token, or the
point where layout resumes (`boundary.node` and `boundary.isAtOrAfter(node)`).
The boundaries on either side of a fragment tell whether an element starts in it:

```js
const start = sourceOrder.boundary(breakToken);
const end = sourceOrder.boundary(fragment.breakToken);
const startsHere = (!start || start.isAtOrAfter(element)) && !end?.isAtOrAfter(element);
```

`findBreakBefore({ fragment, anchor, breakToken, boundary })`, from
`@pagedjs/fragmentainers/fragmentation.js`, returns the main-flow extent
that ends before the line (`"line"`) or block (`"block"`) holding an inline
anchor. It measures the live measurement DOM, so call it during layout.

[LayoutHandler](../src/handlers/handler.js) defines every hook and its input,
and [ParallelFlow](../src/fragmentation/parallel-flow.js) defines the
parallel-flow contract.
