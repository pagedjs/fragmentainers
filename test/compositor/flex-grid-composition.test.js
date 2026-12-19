import { test, expect } from "../browser-fixture.js";

// Eight 20px lines: breaks inside the item on a 100px fragmentainer.
const LINES = Array(8).fill("line").join("<br>");

function composeBox(page, html) {
	return page.evaluate(async (content) => {
		const { Fragmenter } = await import("/src/index.js");

		const template = document.createElement("template");
		template.innerHTML = content;
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			.box > div { margin: 0; font: 10px/20px monospace; }
			.short { height: 40px; }
		`);

		const flow = new Fragmenter(template.content, { width: 300, height: 100, styles: [sheet] });
		const out = [];
		for (const el of flow) {
			document.body.appendChild(el);
			const box = el.querySelector(".box");
			out.push({
				nested: box.querySelectorAll(".box").length,
				children: [...box.children].map(
					(child) => child.className + (child.hasAttribute("data-past-block-end") ? ":done" : ""),
				),
			});
		}
		flow.destroy();
		return out;
	}, html);
}

test.describe("Flex line and grid row composition", () => {
	test("flex items are children of one container clone", async ({ page }) => {
		const result = await composeBox(
			page,
			`<div class="box" style="display:flex;flex-wrap:wrap">
				<div class="tall" style="width:150px">${LINES}</div>
				<div class="short" style="width:150px"></div>
				<div class="short" style="width:300px"></div>
			</div>`,
		);

		expect(result).toEqual([
			{ nested: 0, children: ["tall", "short"] },
			{ nested: 0, children: ["tall", "short:done", "short"] },
		]);
	});

	test("grid items are children of one container clone", async ({ page }) => {
		const result = await composeBox(
			page,
			`<div class="box" style="display:grid;grid-template-columns:1fr 1fr">
				<div class="tall" style="grid-row-start:1">${LINES}</div>
				<div class="short" style="grid-row-start:1"></div>
				<div class="short" style="grid-row-start:2"></div>
			</div>`,
		);

		expect(result).toEqual([
			{ nested: 0, children: ["tall", "short"] },
			{ nested: 0, children: ["tall", "short:done", "short"] },
		]);
	});

	test("column flex item resumes where it broke", async ({ page }) => {
		const result = await page.evaluate(async (lines) => {
			const { Fragmenter } = await import("/src/index.js");

			const template = document.createElement("template");
			template.innerHTML = `<div style="display:flex;flex-direction:column">
				<div id="tall" style="flex:none;font:10px/20px monospace">${lines}</div>
				<div id="next" style="flex:none;height:20px"></div>
			</div>`;

			const flow = new Fragmenter(template.content, { width: 300, height: 100 });
			const out = [];
			for (const el of flow) {
				document.body.appendChild(el);
				const origin = el.getBoundingClientRect();
				out.push(
					[...el.querySelectorAll("[id]")].map((item) => {
						const rect = item.getBoundingClientRect();
						return {
							id: item.id,
							top: Math.round(rect.top - origin.top),
							height: Math.round(rect.height),
							resumed: item.hasAttribute("data-split-from"),
						};
					}),
				);
			}
			flow.destroy();
			return out;
		}, LINES);

		// Five of the eight lines fit the first fragmentainer; three resume.
		expect(result).toEqual([
			[{ id: "tall", top: 0, height: 100, resumed: false }],
			[
				{ id: "tall", top: 0, height: 60, resumed: true },
				{ id: "next", top: 60, height: 20, resumed: false },
			],
		]);
	});
});
