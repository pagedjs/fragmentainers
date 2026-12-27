import {
	INLINE_CLOSE_TAG,
	INLINE_CONTROL,
	INLINE_OPEN_TAG,
	INLINE_TEXT,
} from "../measurement/collect-inlines.js";

// `white-space` values under which spaces and tabs collapse, and under which
// segment breaks do too (CSS Text 3 §4.1).
const COLLAPSES_SPACES = new Set(["normal", "nowrap", "pre-line"]);
const COLLAPSES_BREAKS = new Set(["normal", "nowrap"]);

/**
 * Whether every character of `text` in `[from, to)` is white space that
 * collapses away at the start of a line under `whiteSpace`.
 *
 * @param {string} text
 * @param {number} from
 * @param {number} to
 * @param {string} [whiteSpace] - Computed `white-space` of the text
 * @returns {boolean}
 */
export function collapsesAway(text, from, to, whiteSpace = "normal") {
	const spaces = COLLAPSES_SPACES.has(whiteSpace);
	const breaks = COLLAPSES_BREAKS.has(whiteSpace);
	for (let i = from; i < to; i++) {
		const code = text.charCodeAt(i);
		if (code === 0x20 || code === 0x09) {
			if (!spaces) return false;
		} else if (code === 0x0a || code === 0x0d || code === 0x0c) {
			if (!breaks) return false;
		} else {
			return false;
		}
	}
	return true;
}

/**
 * Whether a text item ends its line with a preserved segment break, the
 * `<br>` of `white-space: pre`, `pre-wrap` and `pre-line`.
 *
 * @param {object} item - A text item
 * @param {string} textContent - InlineItemsData.textContent
 * @returns {boolean}
 */
export function endsWithPreservedBreak(item, textContent) {
	const whiteSpace = item.whiteSpace || "normal";
	if (COLLAPSES_BREAKS.has(whiteSpace)) return false;
	let last = item.endOffset - 1;
	if (COLLAPSES_SPACES.has(whiteSpace)) {
		while (last >= item.startOffset) {
			const code = textContent.charCodeAt(last);
			if (code !== 0x20 && code !== 0x09) break;
			last -= 1;
		}
	}
	return last >= item.startOffset && textContent.charCodeAt(last) === 0x0a;
}

/**
 * Whether the fragment holding flat offsets `[startOffset, endOffset)` holds
 * the empty inline opened at `items[index]`: the one fragment whose first
 * line or a later one renders it.
 *
 * @param {object[]} items - InlineItemsData.items
 * @param {string} textContent - InlineItemsData.textContent
 * @param {number} index - Index of the empty inline's open tag
 * @param {number} startOffset - Offset the fragment resumes at, 0 for the first
 * @param {number} endOffset - Offset the fragment breaks at
 * @param {boolean} continues - Whether another fragment follows `endOffset`
 * @returns {boolean}
 */
export function emptyInlineIsWithin(items, textContent, index, startOffset, endOffset, continues) {
	return (
		(startOffset <= 0 || emptyInlineFollowsBreak(items, textContent, index, startOffset)) &&
		!(continues && emptyInlineFollowsBreak(items, textContent, index, endOffset))
	);
}

/**
 * Whether the inline opened at `items[index]`, whose own content ended at or
 * before `startOffset`, still has a box in the fragment holding
 * `[startOffset, endOffset)`: it closes around an empty inline that starts
 * that fragment's first line.
 *
 * @param {object[]} items - InlineItemsData.items
 * @param {string} textContent - InlineItemsData.textContent
 * @param {number} index - Index of the inline's open tag
 * @param {number} startOffset - Offset the fragment resumes at
 * @param {number} endOffset - Offset the fragment breaks at
 * @param {boolean} continues - Whether another fragment follows `endOffset`
 * @returns {boolean}
 */
export function closesAroundEmptyInlineWithin(items, textContent, index, startOffset, endOffset, continues) {
	// Rendered text between the inline and the fragment: no empty inline in
	// it reaches the fragment, whatever precedes it.
	for (let i = startOffset - 1; i >= items[index].endOffset; i--) {
		const code = textContent.charCodeAt(i);
		if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d && code !== 0x0c) {
			return false;
		}
	}
	let depth = 1;
	for (let i = index + 1; i < items.length && depth > 0; i++) {
		const item = items[i];
		if (item.type === INLINE_CLOSE_TAG) {
			depth -= 1;
		} else if (item.type === INLINE_OPEN_TAG) {
			depth += 1;
			if (
				item.startOffset === item.endOffset &&
				emptyInlineIsWithin(items, textContent, i, startOffset, endOffset, continues)
			) {
				return true;
			}
		}
	}
	return false;
}

/**
 * Whether the empty inline opened at `items[index]` renders after a break at
 * flat offset `offset`, as the browser lays out the lines around it.
 *
 * An empty inline occupies no offset, so the break offset alone does not
 * place one that sits at it. The line breaker does: at a soft wrap the empty
 * inline stays at the end of the line before the break. It starts the line
 * after only when that line begins at a forced break (nothing but collapsed
 * white space lies between the forced break, the inline and the break
 * offset), or when it is inside an inline whose content begins after the
 * break.
 *
 * @param {object[]} items - InlineItemsData.items
 * @param {string} textContent - InlineItemsData.textContent
 * @param {number} index - Index of the empty inline's open tag
 * @param {number} offset - Flat offset of the break
 * @returns {boolean}
 */
export function emptyInlineFollowsBreak(items, textContent, index, offset) {
	if (items[index].startOffset > offset) return true;

	// Up to the break offset: only white space that collapses at a line start
	for (let i = index + 1; i < items.length; i++) {
		const item = items[i];
		if (item.type === INLINE_OPEN_TAG || item.type === INLINE_CLOSE_TAG) continue;
		if (item.startOffset >= offset) break;
		if (item.type !== INLINE_TEXT) return false;
		const end = Math.min(item.endOffset, offset);
		if (!collapsesAway(textContent, item.startOffset, end, item.whiteSpace)) return false;
	}

	// Back to the content that ends the previous line
	let closed = 0;
	for (let i = index - 1; i >= 0; i--) {
		const item = items[i];
		if (item.type === INLINE_CLOSE_TAG) {
			closed += 1;
		} else if (item.type === INLINE_OPEN_TAG) {
			if (closed > 0) closed -= 1;
			// An enclosing inline with content past the break: nothing but
			// collapsed white space precedes that content, so the inline starts
			// after the break and takes its empty inline with it.
			else if (item.endOffset > offset) return true;
		} else if (item.type === INLINE_CONTROL) {
			return true;
		} else if (item.type !== INLINE_TEXT) {
			return false;
		} else if (!collapsesAway(textContent, item.startOffset, item.endOffset, item.whiteSpace)) {
			return endsWithPreservedBreak(item, textContent);
		}
	}
	return true;
}
