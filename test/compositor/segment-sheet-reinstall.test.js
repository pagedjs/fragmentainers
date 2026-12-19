import { test, expect } from "../browser-fixture.js";

test.describe("Segment sheet reinstall (HND-3)", () => {
	test("replays a sibling match captured across a forced-break segment boundary", async ({
		page,
	}) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				h2, p { height: 40px; margin: 0; color: rgb(0, 0, 0); }
				h2 + p { color: rgb(255, 0, 0); }
			`);

			const source = document.createDocumentFragment();
			const heading = document.createElement("h2");
			heading.textContent = "Heading";
			const following = document.createElement("p");
			following.textContent = "Following";
			following.style.breakBefore = "page";
			source.append(heading, following);

			const layout = new Fragmenter(source, { width: 300, height: 200, styles: [sheet] });
			const flowResult = layout.flow();
			const flow = Array.from(flowResult);
			for (const fragmentainer of flow) document.body.appendChild(fragmentainer);
			const pageWithFollowing = flow.find((el) => el.querySelector("p"));
			const color = getComputedStyle(pageWithFollowing.querySelector("p")).color;
			for (const fragmentainer of flow) fragmentainer.remove();
			layout.destroy();
			return { pageCount: flow.length, color };
		});

		expect(result.pageCount).toBe(2);
		expect(result.color).toBe("rgb(255, 0, 0)");
	});

	test("replaces the composite rule when a handler sheet changes", async ({ page }) => {
		const scopes = await page.evaluate(async () => {
			const { Fragmenter, LayoutHandler } = await import("/src/index.js");

			class SegmentStyle extends LayoutHandler {
				sheet = new CSSStyleSheet();

				afterMeasurement({ segment }) {
					this.sheet.replaceSync(`.segment${segment} { color: red; }`);
				}

				getAdoptedSheets() {
					return [this.sheet];
				}
			}

			const template = document.createElement("template");
			template.innerHTML = '<p>first</p><p style="break-before: page">second</p>';
			const handlers = Fragmenter.handlers;
			Fragmenter.handlers = [...handlers, SegmentStyle];
			let flow;
			try {
				flow = new Fragmenter(template.content, { width: 400, height: 600 });
				return Array.from(flow, () => {
					const rules = document.adoptedStyleSheets.flatMap((sheet) => [...sheet.cssRules]);
					return rules
						.map((rule) => rule.cssText)
						.filter((text) => text.startsWith("@scope (fragment-container)"));
				});
			} finally {
				Fragmenter.handlers = handlers;
				flow?.destroy();
			}
		});

		expect(scopes).toEqual([
			[expect.stringContaining(".segment0")],
			[expect.stringContaining(".segment1")],
		]);
		expect(scopes[1][0]).not.toContain(".segment0");
	});
});
