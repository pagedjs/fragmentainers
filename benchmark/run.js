// Each sample runs in a fresh browser context, so no compiled code or cache
// carries between samples or between the --compare revisions, which load from
// the same URLs. Timing starts before the Fragmenter is constructed, includes
// preload() for styled books and ends after the pages are appended and a
// forced layout; document loading, image loading and paint are excluded, so
// preload() times font loading and the image checks. Layouts are the
// change in Chromium's LayoutCount from Performance.getMetrics.
import { chromium } from "playwright";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { resolve, join, dirname, basename } from "node:path";
import { parseArgs } from "node:util";
import { comparisonSummary, timingChange } from "./report.js";

const { values, positionals } = parseArgs({
	options: {
		help: { type: "boolean", short: "h" },
		runs: { type: "string" },
		article: { type: "boolean" },
		text: { type: "boolean" },
		repeat: { type: "string" },
		baseline: { type: "string" },
		compare: { type: "string" },
		summary: { type: "string" },
	},
	allowPositionals: true,
});

const ROOT = resolve(import.meta.dirname, "..");
const RUNS = Number(values.runs ?? (values.article ? 9 : 3));
const TEXT = values.article || values.text;
const REPEAT = Number(values.repeat ?? 1);
const CSS = "p { font: 16px/24px Times, serif; margin: 0; padding: 0; widows: 1; orphans: 1; }";

if (values.help || !positionals.length) {
	console.log(`Usage: npm run benchmark -- [--runs N] [--text | --article] [--repeat N] [--baseline previous.tsv | --compare CHECKOUT] BOOK [BOOK ...]

BOOK is an HTML file or a directory containing index.html, such as a book
from a sibling checkout of https://github.com/pagedjs/pagedjs-examples.
Assets must live inside the book's directory.

Modes:
  (default)    The book's body, CSS and local assets, parsed by the debug
               viewer's ContentParser.
  --text       Every paragraph's text, whitespace collapsed, markup dropped,
               on 624x864 pages in Times 16px/24px with orphans and widows 1.
  --article    --text limited to 500 Moby-Dick paragraphs from "Call me Ishmael".
  --repeat N   Lays out the --text or --article paragraphs N times in one flow,
               to expose work that grows with flow length.

Output:
  (default)    TSV of median page count, ms and Chromium layouts per book.
  --baseline   Adds deltas against an earlier TSV of the same mode.
  --compare    Alternates a base checkout with this one and prints Markdown.
  --summary FILE  With --compare, also write a short Markdown summary to FILE.
  --runs N     Measured runs per book (default 3, or 9 with --article).

Compare runs only on the same machine, browser and fonts.
Use npm run --silent to keep npm's header out of saved TSV.`);
	process.exit(values.help ? 0 : 1);
}
if (!Number.isSafeInteger(RUNS) || RUNS < 1) throw Error("--runs must be a positive integer");
if (values.article && values.text) throw Error("Choose --article or --text");
if (!Number.isSafeInteger(REPEAT) || REPEAT < 1) throw Error("--repeat must be a positive integer");
if (REPEAT > 1 && !TEXT) throw Error("--repeat needs --text or --article");
if (values.compare && values.baseline) throw Error("Choose --compare or --baseline");
if (values.summary && !values.compare) throw Error("--summary needs --compare");
const BASE = values.compare && resolve(values.compare);
if (BASE && !existsSync(join(BASE, "src/index.js"))) throw Error("Missing src/index.js in " + BASE);
const MODE = (values.article ? "article" : TEXT ? "text" : "styled") + (REPEAT > 1 ? "-x" + REPEAT : "");
const BASELINE = new Map();
if (values.baseline) {
	const lines = (await readFile(values.baseline, "utf8")).trim().split(/\r?\n/);
	for (const line of lines.slice(1)) {
		const [book, mode, pages, ms, layouts] = line.split("\t");
		if (mode === MODE) BASELINE.set(book, { pages, ms: Number(ms), layouts: Number(layouts) });
	}
	if (!BASELINE.size) throw Error("No " + MODE + " results in " + values.baseline);
}

async function prepare(page, file, checkout) {
	const html = await readFile(file, "utf8");
	const root = dirname(file);
	const base = "http://books.test/book/";
	const failures = new Set();
	await page.route("**/*", async route => {
		const url = route.request().url();
		if (url === base) {
			return route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" });
		}
		const { pathname } = new URL(url);
		// The parser comes from this checkout so --compare prepares both revisions alike.
		if (url === "http://books.test/debug/content-parser.js") {
			return route.fulfill({ path: join(ROOT, pathname) });
		}
		if (url.startsWith("http://books.test/") && /^\/src\/[\w/-]+\.js$/.test(pathname)) {
			return route.fulfill({ path: join(checkout, pathname) });
		}
		if (url.startsWith(base)) {
			const asset = resolve(root, decodeURIComponent(pathname.slice("/book/".length)));
			if (asset.startsWith(root + "/") && existsSync(asset) && statSync(asset).isFile()) {
				return route.fulfill({ path: asset });
			}
		}
		failures.add(url);
		return route.abort();
	});
	await page.goto(base);
	await page.evaluate(async ({ text, article, repeat, css, html }) => {
		const options = {};
		const content = document.createDocumentFragment();
		if (text) {
			const doc = new DOMParser().parseFromString(html, "text/html");
			let paragraphs = [...doc.querySelectorAll("p")];
			if (article) {
				const first = paragraphs.findIndex(p => p.textContent.trimStart().startsWith("Call me Ishmael"));
				if (first < 0 || first + 500 > paragraphs.length) throw Error("Missing Moby-Dick excerpt");
				paragraphs = paragraphs.slice(first, first + 500);
			}
			if (!paragraphs.length) throw Error("No paragraphs");
			for (let copy = 0; copy < repeat; copy++) {
				for (const p of paragraphs) {
					const node = document.createElement("p");
					node.textContent = p.textContent.trim().replace(/\s+/g, " ");
					content.append(node);
				}
			}
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(css);
			Object.assign(options, { width: 624, height: 864, type: "page", styles: [sheet] });
		} else {
			const { ContentParser } = await import("/debug/content-parser.js");
			const parsed = await ContentParser.fromString(html, document.baseURI);
			content.append(parsed.fragment);
			options.styles = parsed.styles;
		}
		window.Fragmenter = (await import("/src/index.js")).Fragmenter;
		const output = document.createElement("div");
		document.body.append(output);
		const source = text ? content.textContent.replace(/\s+/g, "") : null;
		window.fixture = { content, options, output, source };
		// Images start loading once the content is adopted. Wait for them here so
		// preload() in the timed run finds them loaded instead of racing the network.
		await Promise.all(Array.from(content.querySelectorAll("img"), img => img.decode().catch(() => {})));
		await document.fonts.ready;
		void document.body.offsetHeight;
	}, { text: TEXT, article: values.article, repeat: REPEAT, css: CSS, html });
	return failures;
}

async function sample(browser, file, checkout) {
	const page = await browser.newPage();
	try {
		const failures = await prepare(page, file, checkout);
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("Performance.enable");
		async function layouts() {
			const { metrics } = await cdp.send("Performance.getMetrics");
			return metrics.find(metric => metric.name === "LayoutCount").value;
		}
		const before = await layouts();
		const result = await page.evaluate(async text => {
			const { output, content, options, source } = window.fixture;
			const start = performance.now();
			const flow = new window.Fragmenter(content, options);
			if (!text) await flow.preload();
			output.replaceChildren(...flow);
			void output.offsetHeight;
			const ms = performance.now() - start;
			const pages = [...output.children];
			if (!pages.length) throw Error("No pages generated");
			if (flow.fragments.at(-1)?.breakToken) {
				throw Error(`Incomplete flow after ${pages.length} pages, final break token still present`);
			}
			if (!text) return { ms, pages: pages.length };
			const body = pages.map(p => p.textContent.replace(/\s+/g, ""));
			const match = body.join("") === source;
			const { width, height } = pages[0].getBoundingClientRect();
			if (width !== 624 || height !== 864) throw Error("Unexpected page dimensions");
			return { ms, pages: pages.length, match, sizes: body.map(s => s.length) };
		}, TEXT);
		result.layouts = await layouts() - before;
		if (failures.size) throw Error("Failed resources: " + [...failures].slice(0, 3).join(", "));
		return result;
	} finally {
		await page.close();
	}
}

function median(values) {
	const sorted = values.toSorted((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return (sorted[middle] + sorted[sorted.length - 1 - middle]) / 2;
}

function summarize(runs) {
	const pages = runs[0].pages;
	if (runs.some(r => r.pages !== pages)) throw Error("Inconsistent page count");
	if (TEXT && runs.some(r => !r.match || r.sizes.join() !== runs[0].sizes.join())) {
		throw Error("Text or page boundaries differ between runs");
	}
	const ms = median(runs.map(r => r.ms));
	const layouts = median(runs.map(r => r.layouts));
	return { pages, ms, layouts };
}

async function benchmark(browser, input) {
	const file = resolve(statSync(input).isDirectory() ? join(input, "index.html") : input);
	const name = basename(file) === "index.html" ? basename(dirname(file)) : basename(file);
	const current = { root: ROOT, runs: [] };
	const base = { root: BASE, runs: [] };
	const order = BASE ? [base, current] : [current];
	// Round zero warms both revisions before the timed pairs.
	for (let round = 0; round <= RUNS; round++) {
		for (const revision of order) {
			if (revision.error) continue;
			try {
				const result = await sample(browser, file, revision.root);
				if (round) revision.runs.push(result);
				if (round === RUNS) revision.stats = summarize(revision.runs);
			} catch (error) {
				console.error(input, revision.root, error.message);
				revision.error = error;
			}
		}
		order.reverse();
	}
	if (current.error) process.exitCode = 1;
	if (BASE) {
		const a = base.stats;
		const b = current.stats;
		const timing = a?.ms && b ? timingChange(a.ms, b.ms) : null;
		const change = timing ? `${timing.arrow} ${timing.label}` : "—";
		const pair = key => a && b && a[key] === b[key] ? a[key] : `${a?.[key] ?? "—"} → ${b?.[key] ?? "—"}`;
		console.log(`| ${name} | ${a?.ms.toFixed(1) ?? "Failed"} | ${b?.ms.toFixed(1) ?? "Failed"} | ${change} | ${pair("pages")} | ${pair("layouts")} |`);
		return { name, base: a, current: b };
	}
	if (current.error) return;
	const { pages, ms, layouts } = current.stats;
	const row = [name, MODE, pages, ms.toFixed(1), layouts];
	if (values.baseline) {
		const prev = BASELINE.get(name);
		if (prev) row.push(pages - prev.pages, (ms - prev.ms).toFixed(1), layouts - prev.layouts);
		else row.push("new", "new", "new");
	}
	console.log(row.join("\t"));
}

const browser = await chromium.launch();
try {
	console.error("Chromium", browser.version(), "runs", RUNS);
	if (BASE) {
		console.log(`Chromium ${browser.version()} · ${MODE} · median of ${RUNS} runs per revision\n`);
		console.log("| Book | Base (ms) | Current (ms) | Change | Pages | Layouts |");
		console.log("| --- | ---: | ---: | ---: | ---: | ---: |");
	} else {
		console.log("Book\tMode\tPages\tms\tLayouts" + (values.baseline ? "\tΔpages\tΔms\tΔlayouts" : ""));
	}
	const books = [];
	for (const input of positionals) {
		try {
			const result = await benchmark(browser, input);
			if (result) books.push(result);
		} catch (error) {
			console.error(input, error.message);
			process.exitCode = 1;
			books.push({ name: input });
		}
	}
	if (values.summary) await writeFile(values.summary, comparisonSummary(books) + "\n");
} finally {
	await browser.close();
}
