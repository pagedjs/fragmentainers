/**
 * Turn on `FlowContext.verifyBoxes` in the page when the run sets
 * `FRAG_VERIFY_BOXES`. Call after navigating and before the page imports
 * the engine's modules for itself.
 *
 * @param {import("@playwright/test").Page} page
 * @returns {Promise<void>}
 */
export async function applyVerifyBoxes(page) {
	if (!process.env.FRAG_VERIFY_BOXES) return;
	await page.evaluate(async () => {
		const { FlowContext } = await import("/src/fragmentation/flow-context.js");
		FlowContext.verifyBoxes = true;
	});
}
