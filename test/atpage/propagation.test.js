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

test("a padded wrapper does not repeat the forced break of its first child", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter } = await import("/src/index.js");
		const source = document.createElement("template");
		source.innerHTML = '<p>Intro</p><section style="padding-top: 20px"><h1 style="break-before: page">Chapter</h1></section>';
		const flow = new Fragmenter(source.content, { width: 600, height: 800 });
		try {
			return [...flow].map((sheet) => sheet.textContent);
		} finally {
			flow.destroy();
		}
	});
	expect(result).toEqual(["Intro", "Chapter"]);
});

test("nested start and end names select page sizes and join matching siblings", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { createFragments } = await import("/src/fragmentation/create-fragments.js");
		const { PageResolver } = await import("/src/resolvers/page-resolver.js");
		const { blockNode } = await import("/test/fixtures/nodes.js");
		const preamble = () => blockNode({ page: "preamble", blockSize: 20 });
		const root = blockNode({
			children: [
				blockNode({ page: "content", children: [preamble()] }),
				preamble(),
				blockNode({ blockSize: 20 }),
				blockNode({ children: [preamble()] }),
			],
		});
		const resolver = new PageResolver([{ name: "preamble", size: "500px" }]);
		return createFragments(root, resolver).map(({ constraints, childFragments }) =>
			[constraints.namedPage, constraints.contentArea.inlineSize, childFragments.length]);
	});
	expect(result).toEqual([["preamble", 500, 2], [null, 816, 1], ["preamble", 500, 1]]);
});

test("a named wrapper and its sibling share the propagated page across measurement", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, PageResolver } = await import("/src/index.js");
		const source = document.createElement("template");
		source.innerHTML = `<div style="page: outer"><div hidden>hidden</div>
			<div style="page: inner">A</div></div><div style="page: inner">B</div>`;
		const flow = new Fragmenter(source.content, { resolver: new PageResolver([]) });
		try {
			return [...flow].map((sheet) => [sheet.namedPage, sheet.textContent.trim()]);
		} finally {
			flow.destroy();
		}
	});
	expect(result).toEqual([["inner", "AB"]]);
});
