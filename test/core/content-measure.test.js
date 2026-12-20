import { test, expect } from "@playwright/test";

test("measurement host styles apply under nonce-only CSP", async ({ page }) => {
	await page.route("**/test/harness.html", async (route) => {
		const response = await route.fetch();
		await route.fulfill({
			response,
			headers: { ...response.headers(), "content-security-policy": "style-src 'nonce-test'" },
		});
	});
	await page.goto("/test/harness.html");

	const result = await page.evaluate(async () => {
		await import("/src/components/content-measure.js");
		const host = document.createElement("content-measure");
		document.body.appendChild(host);
		const hostStyle = getComputedStyle(host);
		const position = hostStyle.position;
		const left = hostStyle.left;
		const contain = hostStyle.contain;

		const sheet = new CSSStyleSheet();
		sheet.replaceSync("slot { display: flow-root; }");
		const slot = host.setupEmpty([sheet]);
		const contentDisplay = getComputedStyle(slot).display;
		const contentSheets = host.getContentStyles().sheets;
		host.setupEmpty();

		return {
			position, left, contain, contentDisplay,
			contentSheetsMatch: contentSheets.length === 1 && contentSheets[0] === sheet,
			resetPosition: getComputedStyle(host).position,
			resetDisplay: getComputedStyle(slot).display,
			resetContentSheets: host.getContentStyles().sheets.length,
		};
	});

	expect(result).toEqual({
		position: "fixed", left: "-99999px", contain: "strict", contentDisplay: "flow-root",
		contentSheetsMatch: true, resetPosition: "fixed", resetDisplay: "block", resetContentSheets: 0,
	});
});
