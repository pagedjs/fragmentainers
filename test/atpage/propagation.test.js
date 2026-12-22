import { test, expect } from "../browser-fixture.js";

test("a nested forced break moves the wrapper once, even after a zero-height sibling", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { createFragments } = await import("/src/fragmentation/create-fragments.js");
		const { PageResolver } = await import("/src/resolvers/page-resolver.js");
		const { blockNode } = await import("/test/fixtures/nodes.js");
		const section = blockNode({ breakBefore: "right", blockSize: 20 });
		const main = blockNode({ children: [blockNode({ children: [section] })] });
		const root = blockNode({ children: [blockNode({ blockSize: 0 }), main] });
		const pages = createFragments(root, new PageResolver([]));
		return pages.map((p) => p.isBlank ? "blank" : p.childFragments.length);
	});
	expect(result).toEqual([1, "blank", 1]);
});
