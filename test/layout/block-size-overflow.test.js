import { test, expect } from "../browser-fixture.js";

test.describe("Block-size overflow", () => {
	test("preserves unvisited siblings after an oversized child forces a self-break", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter, PageResolver } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				@page { size: 300px 120px; margin: 0; }
				body, div, p { margin: 0; }
				.fixed { height: 150px; }
				.big { line-height: 200px; }
				.fixed > p { height: 18px; line-height: 18px; }
			`);
			const template = document.createElement("template");
			template.innerHTML = `
				<div class="fixed">
					<div class="big">BIG</div>
					<p>B</p><p>C</p><p>D</p>
				</div>
				<p class="after">AFTER</p>`;
			const flow = new Fragmenter(template.content, {
				resolver: PageResolver.fromStyleSheets([sheet]),
				styles: [sheet],
			});
			const context = flow.flow();
			const pages = context.fragments.map((pageFragment) => {
				const fixed = pageFragment.childFragments.find(
					(fragment) => fragment.node?.debugName === "div.fixed",
				);
				const after = pageFragment.childFragments.find(
					(fragment) => fragment.node?.debugName === "p.after",
				);
				return {
					fixed: fixed
						? {
								blockSize: fixed.blockSize,
								consumedBlockSize: fixed.breakToken?.consumedBlockSize ?? null,
								hasSeenAllChildren: fixed.breakToken?.hasSeenAllChildren ?? null,
							}
						: null,
					afterOffset: after?.blockOffset ?? null,
				};
			});
			const rendered = [...context];
			const text = rendered.map((element) => element.textContent.replace(/\s+/g, "")).join("");
			rendered.forEach((element) => element.remove());
			flow.destroy();
			return { pages, text };
		});

		expect(result.text).toBe("BIGBCDAFTER");
		expect(result.pages).toEqual([
			{
				fixed: {
					blockSize: 120,
					consumedBlockSize: 120,
					hasSeenAllChildren: false,
				},
				afterOffset: null,
			},
			{
				fixed: {
					blockSize: 30,
					consumedBlockSize: null,
					hasSeenAllChildren: null,
				},
				afterOffset: 30,
			},
		]);
	});

	test("places content whose padding fills the page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const template = document.createElement("template");
			template.innerHTML = `
				<div style="padding: 384px 0 480px"><h1>Title</h1><p>Author</p></div>
				<div style="padding: 384px 0 470px"><h1>Part</h1></div>
				<p>Rest</p>`;
			const flow = new Fragmenter(template.content, { width: 624, height: 864 });
			try {
				return [...flow].map((element) => element.textContent);
			} finally {
				flow.destroy();
			}
		});
		expect(result).toEqual(["TitleAuthor", "Part", "Rest"]);
	});

	test("a float going on past a finished box does not repeat its content", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync("p, div { margin: 0; font: 16px/20px monospace; orphans: 1; widows: 1 }");
			const template = document.createElement("template");
			template.innerHTML =
				'<div style="height: 20px"><div style="float: left; width: 40px; height: 60px">one one one one one one</div><p>two two</p></div>';
			const flow = new Fragmenter(template.content, { styles: [sheet], width: 200, height: 100 });
			try {
				return [...flow].map((element) => element.textContent.match(/one|two/g));
			} finally {
				flow.destroy();
			}
		});
		expect(result).toEqual([["one", "one", "one", "one", "one", "two", "two"], ["one"]]);
	});
});
