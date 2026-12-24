export const BASE_CSS = `
	@page { size: 300px 200px; margin: 10px; }
	body { margin: 0; }
	p, div, section { margin: 0; font: 16px/20px monospace; }
`;

export const BLOCKS = '<p>One</p><div class="k">K</div><p>Two</p>';

/**
 * Read top-level markup three ways: what the browser computes for `.k`
 * attached to the document, how the measurer segments the source off the
 * document, and the pages the engine lays out.
 *
 * `first` is the text of the measurer's first segment, null when the
 * measurer found no boundary. A forced break the measurer misses is still
 * laid out from computed style inside the one segment, so `pages` alone
 * cannot show what the measurer read.
 *
 * @param {import("@playwright/test").Page} page
 * @param {string} css - Rules appended to the base sheet
 * @param {string} [html] - Top-level source markup
 * @returns {Promise<{ computed: { breakBefore: string, page: string, display: string }|null,
 *   first: string|null, pages: string[], names: (string|null)[] }>}
 */
export async function readTopLevel(page, css, html = BLOCKS) {
	return page.evaluate(
		async ({ html, css }) => {
			const { Fragmenter, PageResolver } = await import("/src/index.js");
			const { DOMMeasurer } = await import("/src/measurement/measure.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(css);
			const parse = () => {
				const template = document.createElement("template");
				template.innerHTML = html;
				return template.content;
			};

			const host = document.createElement("div");
			host.append(parse());
			document.adoptedStyleSheets = [sheet];
			document.body.append(host);
			const target = host.querySelector(".k");
			const style = target ? getComputedStyle(target) : null;
			const computed = style
				? { breakBefore: style.breakBefore, page: style.page, display: style.display }
				: null;
			host.remove();
			document.adoptedStyleSheets = [];

			const measurer = new DOMMeasurer(parse(), [sheet]);
			measurer.prepare();
			measurer.setup();
			const first = measurer.isSegmented
				? [...measurer.contentRoot.children].map((el) => el.textContent).join("")
				: null;
			measurer.release();

			const flow = new Fragmenter(parse(), {
				resolver: PageResolver.fromStyleSheets([sheet]),
				styles: [sheet],
			});
			const elements = [...flow];
			const pages = elements.map((el) => el.textContent.replace(/\s+/g, ""));
			const names = elements.map((el) => el.namedPage ?? null);
			flow.destroy();
			return { computed, first, pages, names };
		},
		{ html, css: BASE_CSS + css },
	);
}
