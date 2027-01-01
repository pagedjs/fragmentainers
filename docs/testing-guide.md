# Testing

Layout tests in `test/` assert values such as break positions and fragment
sizes. Visual reftests in `specs/` compare rendered pages with hand-authored
HTML references. Both run in Chromium through Playwright.
Set `FRAG_TEST_PORT` to override the local server port.

## Layout tests

```sh
npm test -- test/core/break-scoring.test.js
```

Import `test` and `expect` from the [browser fixture](../test/browser-fixture.js).
Run layout inside `page.evaluate()` and return the values for assertions.
Use [DOM elements](../test/core/break-scoring.test.js) for browser
measurement or [mock nodes](../test/fixtures/nodes.js) for predefined box sizes.

## Visual reftests

```sh
npm run specs -- --project fragmentation -g border-padding-overflow
```

Run `FRAG_TRANSFER=1 npm run specs` to test independent composition. The
processor round-trips the fragment tree through JSON, destroys the flow,
composes the fragmentainers in reverse order and displays them in reading order.

The runner checks page counts and compares corresponding screenshots.
A page fails when more than 10 pixels differ. When a difference is known,
raise the limit with `maxDiffPixels` on the entry in `specs/tests.yml` and
say why in a comment.
[Test](../specs/fragmentation/border-padding-overflow.html) ·
[Reference](../specs/fragmentation/border-padding-overflow-ref.html)

### Adding a reftest

1. Define the test case in `specs/fragmentation/my-test.html`.
   The runner injects Fragmentainers into the test page.
2. Define the expected output in `my-test-ref.html`
   using fixed-size `<page-container>` elements. The reference renders
   without the engine.
3. Register the case in [specs/tests.yml](../specs/tests.yml) under the
   existing `fragmentation` key.

```yaml
fragmentation:
  - name: my-test
    type: print
```

Run `npm run specs -- --project fragmentation -g my-test`.

## Diagnosing failures

The HTML report includes the test and reference screenshots.
For page count mismatches, use the [viewer](../README.md#viewer) to
inspect break tokens and element spans.

```sh
npm run --silent fragment -- specs/fragmentation/border-padding-overflow.html --inspect
```

Use `--debug` to display fragment boundaries or `--ref` to open the
reference file without script injection.

For timeouts waiting for `[data-spec-ready]`, check
`document.documentElement.dataset.specError` in DevTools for the
[spec processor](../specs/helpers/process.js) exception.
