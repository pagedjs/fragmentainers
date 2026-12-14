# Fragmentainers

JavaScript fragmentation engine for splitting content across bounded containers (fragmentainers). It implements the [CSS Fragmentation](https://www.w3.org/TR/css-break-3/) model and [CSS Paged Media](https://www.w3.org/TR/css-page-3/) break rules, inspired by the internal block fragmentation architecture of browser layout engines.

Part of [Paged.js](https://pagedjs.org), but can be used independently to fragment content across columns, regions, or pages.

## Installation

```bash
npm install fragmentainers
```

## Usage

### `Fragmenter`

```javascript
import { Fragmenter } from "fragmentainers";

const flow = new Fragmenter(content, options);
for (const el of flow) {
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
- **`width` / `height`** — Resolves to a constraint space for fixed size fragmentation
- **`type`** — Fragmentation type used with `width` / `height` (defaults to `"column"`)
- **`devicePixelRatio`** — Target DPR for line-height rounding
- **`emulatePrintPixelRatio`** — Screen-only matching of print line-height
- **`styleSheet`** — Caller-owned sheet that receives the composite scoped rules and is adopted by the caller on the document or shadow root
- **`continuation`** — `{ fragmentainerIndex, blockOffset }` resume point from another flow

### Pagination with @page styles

```javascript
import { Fragmenter } from "fragmentainers";

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
  @page { size: A4; margin: 2cm; }
`);

const template = document.createElement("template");
template.innerHTML = "<h1>Hello</h1><p>Content to paginate...</p>";

const flow = new Fragmenter(template.content, { styles: [sheet] });

for (const fragmentainer of flow) {
	// Each element is a <fragment-container>
	document.body.appendChild(fragmentainer);
}
```

### Preloading

Layout is synchronous. If fonts or images haven't loaded yet, measurements may be inaccurate. In the example above, call `preload()` after creating the `Fragmenter` and before the `for...of` loop.

```javascript
await flow.preload();
```

- **Images** — set `width` and `height` attributes on `<img>` elements when possible. Images with explicit dimensions are automatically set to `loading="lazy"` and don't need preloading. For images missing `width` or `height`, `preloadImages()` loads the image to determine its dimensions and removes it from the flow on a load error.
- **Fonts** — Ensure web fonts are loaded before layout. `preloadFonts()` registers `@font-face` rules from the supplied content styles and waits for unloaded faces used by those styles.

The measurement element is released automatically when iteration or `flow()` completes, and when a `for...of` loop exits early. Call `destroy()` when the flow is no longer needed to release handlers, generated styles, preloaded fonts, and retained layout state.

## Layout Handlers

```css
.float-top {
	--float-reference: page;
	--float: top;
}
```

```javascript
import { Fragmenter } from "fragmentainers";
import { PageFloat } from "fragmentainers/handlers.js";

// Registration only affects flows constructed afterwards.
Fragmenter.handlers.push(PageFloat);
```

See [Layout Handlers](docs/handlers.md) for the full handler interface and how handlers are added or overridden.

## Emulate Print Pixel Ratio

Blink-based browsers round `line-height: normal` to the device pixel ratio — integer CSS pixels at DPR 1, half-pixels at DPR 2.

For page-based flows in Blink, `emulatePrintPixelRatio` defaults to `true`. When the device pixel ratio differs from 1, layout uses DPR 1 for `line-height: normal`. The generated rules apply only to screen media.

## Documentation

- [Architecture](docs/architecture.md)
- [API Reference](docs/api-reference.md)
- [Layout Algorithms](docs/layout-algorithms.md)
- [Layout Handlers](docs/handlers.md)
- [Browser Engine Reference](docs/browser-engine-reference.md)
- [Testing](docs/testing-guide.md)

## Testing

```bash
npm test                # unit/integration tests
npm run lint            # eslint (separate from tests)
npm run specs           # visual comparison tests
```

Set `FRAG_TEST_PORT` to override the Playwright server port when running multiple checkouts concurrently.

Tests use **Playwright** running in a browser. Each test imports a shared browser fixture and evaluates code inside the browser via `page.evaluate()`.

Spec tests are **reftests** based on the [Web Platform Tests](https://web-platform-tests.org/) approach. Each test has a test HTML file and a reference HTML file — the runner screenshots both and compares them pixel-by-pixel.

## Viewer

From a checkout, run `npm install` followed by `npm link` to register the `fragment` command.

The `fragment` bin opens a spec in a headed browser with the engine live-injected, so you can refresh to re-run after edits:

```bash
fragment specs/at-page/awesome.html                  # interactive (Chromium)
fragment specs/at-page/awesome.html --inspect        # per-page report to stdout
fragment specs/at-page/awesome.html --html out.html  # dump fragmented HTML
fragment specs/at-page/awesome.html --pdf book.pdf   # render to PDF
fragment --help                                      # full flag list
```

## License

MIT
