import { Compositor } from "../../src/index.js";

/**
 * Compose from the last page back to the first, then display in reading order.
 *
 * @param {import("../../src/index.js").Fragmenter} layout
 * @param {CSSStyleSheet[]} styles
 * @returns {Element[]}
 */
export function transfer(layout, styles) {
	const tree = JSON.parse(JSON.stringify(layout.flow()));
	const source = layout.contentRoot;
	layout.destroy();
	const compositor = new Compositor(source, tree, { styles });
	return compositor.fragmentainers.reverse().map((record) => compositor.compose(record)).reverse();
}
