import { RepeatedTableHeader, RepeatedTableFooter } from "./repeated-header.js";
import { FixedPosition } from "./fixed-position.js";

/**
 * Built-in handler classes, in execution order. Frozen: `Fragmenter.handlers`
 * starts as a copy, so registering a handler never changes this list.
 */
export const defaultHandlers = Object.freeze([
	RepeatedTableHeader,
	RepeatedTableFooter,
	FixedPosition,
]);
