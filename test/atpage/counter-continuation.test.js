import { test, expect } from "../browser-fixture.js";

test("restores nested counter scopes inside composed continuations and closes inner scopes", async ({ page }) => {
	await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const css = `
			body { margin: 0; }
			.outer { counter-reset: n; }
			section { margin: 0; }
			p { margin: 0; height: 35px; counter-increment: n; }
			p::before { content: "N=" counters(n, ".") ";"; }
			.inner-start { counter-reset: n 10; }
		`;
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(css);
		document.adoptedStyleSheets = [sheet];
		const source = document.createElement("div");
		source.innerHTML = "<div class=\"outer\"><p>outer first</p><section><p class=\"inner-start\">inner first</p><p>inner second</p><p>inner third</p></section><p>outer second</p></div>";
		window.counterFlow = new Fragmenter(source, { width: 300, height: 80, styles: sheet });
		for (const fragment of window.counterFlow) document.body.appendChild(fragment);
	});
	const read = async () => {
		const client = await page.context().newCDPSession(page);
		try {
			const { documents, strings } = await client.send("DOMSnapshot.captureSnapshot", { computedStyles: [] });
			return documents.flatMap(({ layout }) => layout.text.map((index) => strings[index])).join("").match(/N=[\d.]+;/g) ?? [];
		} finally {
			await client.detach();
		}
	};
	expect(await read()).toEqual(["N=1;", "N=1.11;", "N=2;", "N=3;", "N=4;"]);
	await page.evaluate(() => {
		document.querySelectorAll("fragment-container").forEach((element) => element.remove());
		const fragments = window.counterFlow.reflow(0);
		for (const fragment of fragments) document.body.appendChild(fragment);
	});
	expect(await read()).toEqual(["N=1;", "N=1.11;", "N=2;", "N=3;", "N=4;"]);
	await page.evaluate(() => window.counterFlow.destroy());
});

for (const [label, compose, composed] of [
	["iteration", "iterate", "pages composed during measurement and on the last, composed after the measurer is released"],
	["flow()", "flow", "pages composed after the measurer is released"],
]) {
	test(`keeps each chapter's own counter-reset on ${composed} (${label})`, async ({ page }) => {
		const pages = await page.evaluate(async (compose) => {
			const { Fragmenter } = await import("/src/index.js");
			const css = `
				body { margin: 0; }
				section { margin: 0; counter-reset: sec; }
				.next { break-before: page; }
				p { margin: 0; height: 35px; counter-increment: sec; }
				p::before { content: "[" counters(sec, ".") "]"; }
			`;
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(css);
			document.adoptedStyleSheets = [sheet];
			const template = document.createElement("template");
			template.innerHTML = "<section><p>A1</p><p>A2</p><p>A3</p></section><section class=\"next\"><p>B1</p><p>B2</p><p>B3</p></section><section class=\"next\"><p>C1</p></section>";
			const flow = new Fragmenter(template.content, { width: 300, height: 80, styles: sheet });
			const elements = compose === "flow" ? flow.flow() : flow;
			const result = [];
			for (const element of elements) {
				document.body.appendChild(element);
				result.push(element.textContent);
			}
			return result;
		}, compose);
		expect(pages).toEqual(["[1]A1[2]A2", "[3]A3", "[1]B1[2]B2", "[3]B3", "[1]C1"]);
		const client = await page.context().newCDPSession(page);
		const { documents, strings } = await client.send("DOMSnapshot.captureSnapshot", { computedStyles: [] });
		await client.detach();
		const text = documents.flatMap(({ layout }) => layout.text.map((index) => strings[index])).join("");
		// Unpaged, the same document renders [1]A1[2]A2[3]A3[1]B1[2]B2[3]B3[1]C1.
		expect(text.match(/\[[\d.]+\][A-C]\d/g)).toEqual([
			"[1]A1", "[2]A2", "[3]A3", "[1]B1", "[2]B2", "[3]B3", "[1]C1",
		]);
	});
}
