/**
 * Lay out a 600px-wide container and its first continuation, if any.
 *
 * @param {import("@playwright/test").Page} page
 * @param {number} height - Page height in CSS pixels
 * @param {string} html - One flex or grid container
 * @returns {Promise<{blockSizes: number[], firstPageChildSizes: number[], nativeBlockSize: number, done: boolean}>}
 */
export function layoutContainer(page, height, html) {
	return page.evaluate(async ({ height, html }) => {
		const { runLayoutGenerator, getLayoutAlgorithm } = await import("/src/layout/layout-driver.js");
		const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
		const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

		const container = document.createElement("div");
		container.style.cssText = "position:absolute;left:-9999px;width:600px";
		container.innerHTML = html;
		document.body.appendChild(container);

		const root = new ElementLayoutNode(container.firstElementChild);
		const Algorithm = getLayoutAlgorithm(root);
		function layout(token) {
			const space = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: height,
				fragmentainerBlockSize: height,
				blockFragmentationType: "page",
			});
			return runLayoutGenerator(new Algorithm(root, space, token));
		}

		const first = layout(null);
		const blockSizes = [first.fragment.blockSize];
		const second = first.breakToken && layout(first.breakToken);
		if (second) blockSizes.push(second.fragment.blockSize);
		const nativeBlockSize = container.firstElementChild.offsetHeight;
		container.remove();
		return {
			blockSizes,
			firstPageChildSizes: first.fragment.childFragments.map((child) => child.blockSize),
			nativeBlockSize,
			done: !second?.breakToken,
		};
	}, { height, html });
}
