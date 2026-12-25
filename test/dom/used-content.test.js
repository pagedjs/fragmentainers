import { test, expect } from "../browser-fixture.js";

const WIDTHS = `
	@page { size: 200px 100px; margin: 0; }
	@page :left { size: 300px 100px; }
	body, p, ol { margin: 0; font: 16px/20px monospace; }
`;

/**
 * Lay `html` out page by page.
 *
 * @returns {Promise<{ planned: number[], rendered: number[], ends: number[], spacing: string[], text: string[], measured: string[], isRestored: boolean }>}
 *   `planned` and `rendered` are the block sizes of each page's paragraphs and list items, `ends`
 *   where its last box ends, `spacing` the letter spacing of its first box's
 *   first line, and `measured` the text left in the measurement once the page is laid out
 */
function paginate(page, html, css) {
	return page.evaluate(({ html, css }) => import("/src/index.js").then(({ Fragmenter }) => {
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(css);
		const template = document.createElement("template");
		template.innerHTML = html;
		const root = document.createElement("div");
		root.append(template.content);
		const flow = new Fragmenter(root, { styles: [sheet] });
		const boxSizes = ({ node, blockSize, childFragments }) => node?.element?.matches("p, li")
			? blockSize
			: childFragments.reduce((sum, child) => sum + boxSizes(child), 0);
		const result = { planned: [], rendered: [], ends: [], spacing: [], text: [], measured: [], leaked: false };
		for (const element of flow) {
			const fragment = flow.fragments.at(-1);
			element.style.cssText = `display: block; width: ${fragment.constraints.contentArea.inlineSize}px`;
			document.body.append(element);
			if (element.querySelector("[data-resumed], [data-measure-margin], [data-counter-marker]")) {
				result.leaked = true;
			}
			const boxes = [...element.querySelectorAll("p, li")];
			result.planned.push(boxSizes(fragment));
			result.rendered.push(boxes.reduce((sum, box) => sum + box.getBoundingClientRect().height, 0));
			result.ends.push((boxes.at(-1)?.getBoundingClientRect().bottom ?? 0) - element.getBoundingClientRect().top);
			result.spacing.push(boxes[0] && getComputedStyle(boxes[0], "::first-line").letterSpacing);
			result.text.push(element.textContent);
			result.measured.push(document.querySelector("content-measure")?.contentRoot.textContent ?? "");
		}
		flow.destroy();
		result.isRestored = root.innerHTML === html;
		return result;
	}), { html, css });
}

// Uneven lengths, so that a line's end depends on where the text before it wrapped.
const words = (from, count) => Array.from({ length: count }, (_, i) => `w${from + i}`.padEnd(3 + ((i * i * 7) % 13), "x")).join(" ");

test.describe("used content", () => {
	test("text resumed at another width is measured from the start of a line", async ({ page }) => {
		const { planned, rendered, text, isRestored, leaked } = await paginate(page, `<p>${words(0, 200)}</p>`, WIDTHS);

		expect(planned.length).toBeGreaterThan(5);
		expect(planned).toEqual(rendered);
		expect(text.join(" ").match(/w\d+/g)).toHaveLength(200);
		expect(isRestored).toBe(true);
		expect(leaked).toBe(false);
	});

	test("finished boxes leave the measurement when the width changes, and only then", async ({ page }) => {
		const html = Array.from({ length: 12 }, (_, i) => `<p>P${i}. ${words(0, 12)}</p>`).join("");
		const resized = await paginate(page, html, WIDTHS);
		const sameWidth = await paginate(page, html, WIDTHS.replace("300px", "200px"));

		expect(resized.measured[2]).not.toContain("P0.");
		expect(resized.measured[2]).toContain("P11.");
		expect(sameWidth.measured[2]).toContain("P0.");
	});

	test("a box moved whole to a page of another width loses its margin", async ({ page }) => {
		const { ends } = await paginate(page, `<p style="height: 100px"></p><p style="margin: 20px 0">${words(0, 60)}</p>`, WIDTHS);

		expect(ends[1]).toBe(100);
	});

	test("only the page with the first line of a box styles it", async ({ page }) => {
		const css = `${WIDTHS} li::first-line { letter-spacing: 12px; }`;
		const float = "<div style='float: left; width: 200px; height: 100px'></div>";
		for (const sheet of [css, css.replace("300px", "200px")]) {
			const plain = await paginate(page, `<ol><li>${words(0, 60)}</li></ol>`, sheet);
			const afterFloat = await paginate(page, `<ol><li>${float}${words(0, 60)}</li></ol>`, sheet);

			expect(plain.planned).toEqual(plain.rendered);
			expect(plain.spacing.slice(0, 3)).toEqual(["12px", "normal", "normal"]);
			expect(afterFloat.planned.slice(1)).toEqual(afterFloat.rendered.slice(1));
			expect(afterFloat.spacing.slice(1, 4)).toEqual(["12px", "normal", "normal"]);
		}
	});

	test("counters and list numbers go on from the removed content", async ({ page }) => {
		const css = `${WIDTHS}
			p { counter-increment: n; }
			p::before { content: counter(n, upper-roman) ". "; }
			ol { list-style: inside upper-roman; padding: 0; }
		`;
		const paragraphs = await paginate(page, Array.from({ length: 30 }, () => `<p>${words(0, 9)}</p>`).join(""), css);
		const list = Array.from({ length: 30 }, () => `<li>${words(0, 9)}</li>`).join("");
		const items = await paginate(page, `<ol>${list}</ol>`, css);
		const wrappedItems = await paginate(page, `<ol><li value="70">A</li><div>${list}</div></ol>`, css);

		expect(paragraphs.planned).toEqual(paragraphs.rendered);
		expect(items.planned).toEqual(items.rendered);
		expect(wrappedItems.planned).toEqual(wrappedItems.rendered);
	});

	test("quotations resumed at another width keep their closing marks", async ({ page }) => {
		const css = `${WIDTHS} q { quotes: "x" "xxxxxxxxxxxx"; }`;
		const html = Array.from({ length: 12 }, (_, i) => `<p><q>${words(i, 40 + (i % 5))}</q></p>`).join("");
		const { planned, rendered, isRestored, leaked } = await paginate(page, html, css);

		expect(planned).toEqual(rendered);
		expect(isRestored).toBe(true);
		expect(leaked).toBe(false);
	});

	test("a table and a sliced monolithic box keep their own content and numbers", async ({ page }) => {
		const css = `${WIDTHS}
			section { counter-reset: n 75; }
			p { counter-increment: n; }
			p::before { content: counter(n) ". "; }
			table { border-spacing: 0; } td { padding: 0; }
			.box { overflow: auto; height: 250px; }
		`;
		const paragraphs = (name) => Array.from({ length: 12 }, (_, i) => `<p>${name}${i}z ${words(0, 9)}</p>`).join("");
		// The last row is number 99. One more digit and a row no longer fits a line of the narrow page.
		const rows = Array.from({ length: 12 }, (_, i) => `<tr><td><p>${`R${i}z`.padEnd(16, "x")}</p></td></tr>`).join("");
		const table = await paginate(page, `<section>${paragraphs("P")}<table>${rows}</table>${paragraphs("Q")}</section>`, css);
		const box = await paginate(page, `${paragraphs("P")}<div class="box">inside</div>${paragraphs("Q")}`, css);

		const inTable = table.measured.find((_, i) => table.text[i].includes("R11z"));
		expect(inTable).not.toContain("P0z");
		expect(inTable).toContain("R0z");
		expect(table.planned).toEqual(table.rendered);
		expect(box.measured.some((text) => text.includes("inside") && !text.includes("P0z"))).toBe(true);
	});
});
