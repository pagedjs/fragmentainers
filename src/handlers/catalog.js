import { RepeatedTableHeader } from "./repeated-header.js";
import { FixedPosition } from "./fixed-position.js";
import { StyleResolver } from "./style-resolver.js";
import { EmulatePrintPixelRatio } from "./normalize.js";
import { BodyRewriter } from "./body-rewriter.js";
import { PseudoElements } from "./pseudo-elements.js";
import { WritingModes } from "./writing-modes.js";

/**
 * Built-in handler classes, in execution order. Frozen: `Fragmenter.handlers`
 * starts as a copy, so registering a handler never changes this list.
 */
export const defaultHandlers = Object.freeze([
	RepeatedTableHeader,
	FixedPosition,
	StyleResolver,
	EmulatePrintPixelRatio,
	BodyRewriter,
	PseudoElements,
	WritingModes,
]);
