import { test as base, expect } from "@playwright/test";
import { applyVerifyBoxes } from "./verify-boxes.js";

export const test = base.extend({
	page: async ({ page }, use) => {
		await page.goto("/test/harness.html");
		await applyVerifyBoxes(page);
		await use(page);
	},
});

export { expect };
