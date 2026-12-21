import { EXTENT_TOLERANCE } from "./line-box.js";

/** @import { LayoutNode } from "../layout/layout-node-base.js" */

/**
 * Return `box[key]`, reading it into the record first when absent. Under
 * `FlowContext.verifyBoxes` a recorded value is also read live, and a
 * difference beyond `EXTENT_TOLERANCE` throws.
 *
 * @param {LayoutNode} node - Owner of the record
 * @param {object} box - The node's record for the current layout epoch
 * @param {string} key - The record field
 * @param {() => *} read - Reads the value from the browser
 * @param {(value: *) => number[]} numbers - The values compared under verify
 * @returns {*}
 */
export function boxValue(node, box, key, read, numbers) {
	if (box[key] == null) {
		box[key] = read();
	} else if (node.context.verifyBoxes) {
		const stored = numbers(box[key]);
		const live = numbers(read());
		const same =
			stored.length === live.length &&
			stored.every((value, i) => Math.abs(value - live[i]) <= EXTENT_TOLERANCE);
		if (!same) {
			throw new Error(`Stale box: ${node.debugName} ${key} is [${stored}], the browser has [${live}]`);
		}
	}
	return box[key];
}
