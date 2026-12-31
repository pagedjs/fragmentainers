# Fragmentainers

JavaScript fragmentation engine for splitting content across bounded containers (fragmentainers). It implements the [CSS Fragmentation](https://www.w3.org/TR/css-break-3/) model and [CSS Paged Media](https://www.w3.org/TR/css-page-3/) break rules, inspired by the internal block fragmentation architecture of browser layout engines.

Part of [Paged.js](https://pagedjs.org), but can be used independently to fragment content across columns, regions, or pages.

## Installation

```bash
npm install @pagedjs/fragmentainers
```

## Usage

### `Fragmenter`

`Fragmenter` manages the sequence of pages, columns or regions that form the fragmentation context. Iterate over `fragmenter` to render as layout proceeds. Call `fragmenter.flow()` to finish layout and get the content as a `FragmentedFlow`.

```javascript
import { Fragmenter } from "@pagedjs/fragmentainers";

const fragmenter = new Fragmenter(content, options);
for (const el of fragmenter) {
	// Each element is a <fragment-container>
	document.body.appendChild(el);
}
```

**Content**

- **`DocumentFragment`** — from `template.content` or `document.createDocumentFragment()`. Layout moves the nodes out of the fragment. Use `template.content.cloneNode(true)` to preserve the template.

- **`Element`** — cloned into a new DocumentFragment

**Options**

Sizing options in order of precedence are `constraintSpace`, `resolver`, then `width` / `height`. If omitted, page size is resolved from `@page` rules.

- **`styles`** — `CSSStyleSheet[]` applied via `adoptedStyleSheets`
- **`constraintSpace`** — `ConstraintSpace` for sizing
- **`resolver`** — A `PageResolver` or `RegionResolver` instance
- **`width` / `height` / `inlineSize` / `blockSize`** — Resolves to a constraint space for fixed size fragmentation
- **`type`** — Fragmentation type used with a fixed size (defaults to `"column"`)
- **`devicePixelRatio`** — Target DPR for line-height rounding
- **`emulatePrintPixelRatio`** — Screen-only matching of print line-height
- **`styleSheet`** — Caller-owned sheet that receives the composite scoped rules and is adopted by the caller on the document or shadow root
- **`continuation`** — `{ fragmentainerIndex, blockOffset }` resume point from another flow

### Pagination with `@page` styles

Each section starts on a new page. Iterating over `fragmenter` returns one `<fragment-container>` per page.
Each element exposes its zero-based `fragmentIndex`, the CSS page name (`namedPage`), and the available dimensions in `constraints.contentArea`.

```html
<template id="content">
	<article>
		<section>Introduction</section>
		<section>Chapter 1</section>
		<section>Chapter 2</section>
	</article>
</template>
<div id="pages"></div>
```

```javascript
import { Fragmenter } from "@pagedjs/fragmentainers";

const content = document.querySelector("#content").content;
const pages = document.querySelector("#pages");
const sheet = new CSSStyleSheet();
sheet.replaceSync(`
	@page { size: A4; margin: 2cm; }
	section + section { break-before: page; }
`);

const fragmenter = new Fragmenter(content.cloneNode(true), { styles: [sheet] });

for (const page of fragmenter) {
	pages.appendChild(page);
}
```

### Preloading

Layout is synchronous. If fonts or images haven't loaded yet, measurements may be inaccurate. In the example above, call `preload()` after creating the `Fragmenter` and before the `for...of` loop. Handlers prepare the content as `preload()` starts, so make your own changes to it before then.

```javascript
await fragmenter.preload();
```

- **Images** — set `width` and `height` attributes on `<img>` elements when possible. Images with explicit dimensions are automatically set to `loading="lazy"` and don't need preloading. For images missing `width` or `height`, `preloadImages()` loads the image to determine its dimensions and removes it from the flow on a load error.
- **Fonts** — Ensure web fonts are loaded before layout. `preloadFonts()` registers `@font-face` rules from the supplied content styles and waits for unloaded faces used by those styles.

### Page ranges, reflow and cleanup

For a page range, use `fragmenter.flow({ start, stop })` in place of the loop above. Indexes start at zero and `stop` is exclusive. The returned `FragmentedFlow` counts all three pages and creates elements for pages 2 and 3 when iterated.

```javascript
const flow = fragmenter.flow({ start: 1, stop: 3 });
const totalPages = flow.fragmentainerCount;
pages.replaceChildren(...flow);

const section = document.createElement("section");
section.textContent = "Chapter 3";
fragmenter.contentRoot.querySelector("article").appendChild(section);

const updated = fragmenter.reflow(0, { rebuild: true });
pages.replaceChildren(...updated);

function cleanup() {
	pages.replaceChildren();
	fragmenter.destroy();
}
```

`reflow(fromIndex)` resumes layout at the given fragmentainer index. Use `rebuild: true` after adding or removing nodes in the source DOM.

A handler can revise the layout once the last page is laid out. When the loop ends, `fragmenter.layoutChangedFrom` is the index of the first page already yielded that no longer matches, or `null`. Compose their replacements with `fragmenter.flow({ start, stop })`, whose range counts from the flow's first page.

The measurement element is released automatically when iteration or `flow()` completes, and when a `for...of` loop exits early. Call `cleanup()` when the pages are no longer needed. `fragmenter.destroy()` releases handlers, generated styles, preloaded fonts, and retained layout state.

### Fixed dimensions

To use fixed-size containers, pass `width` and `height` in CSS pixels when creating the flow.

```javascript
const fragmenter = new Fragmenter(content.cloneNode(true), { width: 600, height: 800 });
pages.replaceChildren(...fragmenter);
```

### Regions

`RegionResolver` reads the dimensions of each region element. Iterate over the regions and call `fragmenter.next()` once per region.

```html
<div class="region" style="width: 300px; height: 200px"></div>
<div class="region" style="width: 400px; height: 300px"></div>
```

```javascript
import { RegionResolver } from "@pagedjs/fragmentainers";

const regions = [...document.querySelectorAll(".region")];
const resolver = new RegionResolver(regions);
const fragmenter = new Fragmenter(content.cloneNode(true), { resolver });

for (const region of regions) {
	const { value, done } = fragmenter.next();
	if (done) break;
	region.appendChild(value);
}
fragmenter.releaseMeasurer();
```

## Layout Handlers

A layout handler changes how content is measured, laid out or rendered.

```javascript
import { Fragmenter, LayoutHandler } from "@pagedjs/fragmentainers";

class PageNumber extends LayoutHandler {
	afterRender({ element }) {
		element.dataset.pageNumber = element.fragmentIndex + 1;
	}
}

// Registration only affects flows constructed afterwards.
Fragmenter.handlers.register(PageNumber);
```

See [Layout Handlers](docs/handlers.md) for registration and hook timing.

## Emulate Print Pixel Ratio

Blink-based browsers round `line-height: normal` to the device pixel ratio — integer CSS pixels at DPR 1, half-pixels at DPR 2.

For page-based flows in Blink, `emulatePrintPixelRatio` defaults to `true`. When the device pixel ratio differs from 1, layout uses DPR 1 for `line-height: normal`. The generated rules apply only to screen media.

## Documentation

- [CSS Fragmentation](docs/css-fragmentation.md)
- [Architecture](docs/architecture.md)
- [Layout Handlers](docs/handlers.md)
- [Testing](docs/testing-guide.md)

## Testing

```bash
npm test                # unit/integration tests
npm run lint            # eslint (separate from tests)
npm run specs           # visual comparison tests
npm run benchmark -- ../pagedjs-examples/moby-dick
```

Set `FRAG_TEST_PORT` to override the Playwright server port when running multiple checkouts concurrently.

Tests use **Playwright** running in a browser. Each test imports a shared browser fixture and evaluates code inside the browser via `page.evaluate()`.

Spec tests are **reftests** based on the [Web Platform Tests](https://web-platform-tests.org/) approach. Each test has a test HTML file and a reference HTML file — the runner screenshots both and compares them pixel-by-pixel.

## Viewer

From a checkout, install the dependencies and Chromium with `npm install` and `npx playwright install chromium`.

The `fragment` script opens a spec in a headed browser and runs the engine after each refresh.

```bash
npm run fragment -- specs/at-page/awesome.html                     # interactive (Chromium)
npm run --silent fragment -- specs/at-page/awesome.html --inspect  # per-page report to stdout
npm run fragment -- specs/at-page/awesome.html --html out.html      # dump fragmented HTML
npm run fragment -- specs/at-page/awesome.html --pdf book.pdf      # render to PDF
npm run fragment -- --help                                         # full flag list
```

## License

MIT
