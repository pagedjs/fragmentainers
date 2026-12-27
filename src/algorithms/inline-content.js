import { InlineBreakToken, DEFAULT_HYPHEN } from "../fragmentation/tokens.js";
import { Fragment } from "../fragmentation/fragment.js";
import { BreakScore } from "../fragmentation/break-scoring.js";
import { INLINE_TEXT, INLINE_CONTROL, INLINE_ATOMIC } from "../measurement/collect-inlines.js";
import { DEFAULT_OVERFLOW_THRESHOLD } from "../fragmentation/fragmentation-context.js";
import { FRAGMENTATION_NONE } from "../fragmentation/constraint-space.js";
import { computeLineExtents, UnmeasuredError } from "../measurement/line-box.js";
import { hasNonCollapsibleText } from "../styles/css-values.js";
import { HORIZONTAL_AXES } from "../layout/flow-axes.js";

/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

/**
 * Given a flat textContent offset, find the kText item that contains it
 * and return the item index plus the local offset within that item's domNode.
 * Returns null if the offset falls outside any kText item.
 */
function findItemAtOffset(items, flatOffset) {
	for (let i = 0; i < items.length; i++) {
		const item = items[i];
		if (item.type !== INLINE_TEXT) continue;
		if (flatOffset >= item.startOffset && flatOffset < item.endOffset) {
			return { itemIndex: i, localOffset: flatOffset - item.startOffset, item };
		}
	}
	return null;
}

/**
 * The atomic inline or `<br>` that occupies a flat textContent offset, or
 * null when the offset is a text character's.
 *
 * @param {object[]} items - InlineItemsData.items
 * @param {number} flatOffset - Offset into the flat textContent
 * @returns {object|null} The INLINE_ATOMIC or INLINE_CONTROL item
 */
function findBoxAtOffset(items, flatOffset) {
	for (const item of items) {
		if (item.type !== INLINE_ATOMIC && item.type !== INLINE_CONTROL) continue;
		if (flatOffset >= item.startOffset && flatOffset < item.endOffset) return item;
	}
	return null;
}

// White-space values that collapse trailing space at a soft wrap
// (CSS Text §4.1.1).
const COLLAPSING_WHITE_SPACE = new Set(["normal", "nowrap", "pre-line", "pre-wrap"]);

function hasTrailingCollapsibleSpace(items, textContent, flatOffset) {
	if (flatOffset <= 0 || flatOffset > textContent.length) return false;
	if (textContent.charCodeAt(flatOffset - 1) !== 0x20) return false;
	const loc = findItemAtOffset(items, flatOffset - 1);
	if (!loc) return false;
	return COLLAPSING_WHITE_SPACE.has(loc.item.whiteSpace || "normal");
}

function skipLeadingCollapsibleSpace(items, textContent, flatOffset) {
	let item = null;
	while (flatOffset < textContent.length) {
		if (textContent.charCodeAt(flatOffset) !== 0x20) return flatOffset;
		// Reuse the current text item while the offset stays within it; only
		// rescan when the run crosses into the next item (avoids an O(items)
		// findItemAtOffset per space char).
		if (!item || flatOffset < item.startOffset || flatOffset >= item.endOffset) {
			const loc = findItemAtOffset(items, flatOffset);
			if (!loc) return flatOffset;
			item = loc.item;
		}
		if (!COLLAPSING_WHITE_SPACE.has(item.whiteSpace || "normal")) return flatOffset;
		flatOffset += 1;
	}
	return flatOffset;
}

/**
 * Classify the break as hyphenated, honoring the containing item's
 * `hyphens` CSS property. Returns the resolved `hyphenate-character`
 * glyph (ready to render) or null when the break is not hyphenated.
 *
 * `hyphens: manual` → soft-hyphen (U+00AD) break points only
 * `hyphens: auto`   → soft-hyphen OR mid-word dictionary breaks
 * `hyphens: none`   → never hyphenated
 */
function computeHyphenation(items, textContent, flatOffset) {
	if (flatOffset <= 0 || flatOffset >= textContent.length) return null;
	const loc = findItemAtOffset(items, flatOffset - 1);
	if (!loc) return null;

	const hyphens = loc.item.hyphens || "manual";
	if (hyphens === "none") return null;

	const before = textContent.charCodeAt(flatOffset - 1);
	const after = textContent.charCodeAt(flatOffset);
	// U+FFFC stands for an atomic inline in the flat text: no word runs through it.
	const isWordChar = (c) => c > 0x20 && c !== 0x00ad && c !== 0xfffc;
	const softHyphenBefore = before === 0x00ad;
	const midWord = isWordChar(before) && isWordChar(after);

	const hyphenated = softHyphenBefore || (hyphens === "auto" && midWord);
	if (!hyphenated) return null;

	return resolveHyphenateCharacter(loc.item.hyphenateCharacter);
}

// Computed style serializes `<string>` with quotes intact (e.g. `"-"`,
// `"\u2053"`) and passes CSS escape sequences through unevaluated. This
// strips one layer of straight quotes; it does not re-evaluate escapes
// or handle escaped quotes within the string.
function resolveHyphenateCharacter(raw) {
	if (!raw || raw === "auto") return DEFAULT_HYPHEN;
	const m = raw.match(/^"(.*)"$|^'(.*)'$/);
	return m ? (m[1] ?? m[2]) : raw;
}

/**
 * Advance itemIndex/textOffset to the item containing a given flat offset.
 */
function advanceToOffset(items, flatOffset, textContentLength) {
	for (let i = 0; i < items.length; i++) {
		const item = items[i];
		if (item.endOffset > flatOffset) {
			return { itemIndex: i, textOffset: flatOffset };
		}
	}
	return { itemIndex: items.length, textOffset: textContentLength };
}

/**
 * True if the item list contains any content-carrying items
 * (text, control, or atomic) — i.e. anything that can produce a line box.
 * False for lists of only open/close tags, where the element is empty.
 */
function hasContentItems(items) {
	return items.some(
		(item) =>
			item.type === INLINE_TEXT || item.type === INLINE_CONTROL || item.type === INLINE_ATOMIC,
	);
}

/**
 * Inline content layout algorithm.
 *
 * Lays out the line boxes of an anonymous inline node (the inline-level
 * content of a block container) and breaks between them — Class B break
 * points (CSS Fragmentation §4.1). The box that contains the lines is the
 * block container's concern: its block-size, padding, border and
 * decorations at breaks are handled by BlockContainerAlgorithm, so a
 * fragment produced here is exactly the extent of the lines it places.
 *
 * Content-addressed via itemIndex + textOffset — survives
 * inline-size changes between fragmentainers.
 *
 * Never yields a LayoutRequest — all measurement happens via the
 * node's inlineItemsData + measurer. The `*layout()` generator still
 * runs under the standard dispatch protocol; it returns the final
 * `{ fragment, breakToken, breakScore }` on its first `.next()`.
 */
// Sub-pixel slack when snapping a character or a box to its line.
const LINE_SNAP_TOLERANCE = 0.0625;

/**
 * Index of the line that holds a character or a box with its block-axis
 * center at `center`.
 */
function lineIndexAtCenter(boundaries, center) {
	if (!Number.isFinite(center)) return boundaries.length;
	for (let i = boundaries.length - 1; i >= 0; i--) {
		if (center > boundaries[i] + LINE_SNAP_TOLERANCE) return i;
	}
	return 0;
}

/**
 * Lays out an inline formatting context into line fragments.
 *
 * @returns {InlineContentAlgorithm} Inline content layout algorithm
 */
export class InlineContentAlgorithm {
	#node;
	#constraintSpace;

	// Cross-phase state (set during layout, consumed by #buildOutput)
	#lineFragments = [];
	#blockOffset = 0;
	#isContinuation;
	#itemIndex;
	#textOffset;
	#consumedLines = 0;
	#remainingLines = 0;
	#lineExtents = [];
	#hasTrailingCollapsibleSpace = false;
	#breakScore = BreakScore.PERFECT;

	/**
	 * @param {LayoutNode} node - Inline container to lay out
	 * @param {ConstraintSpace} constraintSpace - Available fragmentainer space
	 * @param {InlineBreakToken|null} breakToken - Previous inline continuation
	 */
	constructor(node, constraintSpace, breakToken) {
		this.#node = node;
		this.#constraintSpace = constraintSpace;
		this.#isContinuation = breakToken != null;
		this.#itemIndex = breakToken?.itemIndex ?? 0;
		this.#textOffset = breakToken?.textOffset ?? 0;
	}

	get node() {
		return this.#node;
	}

	// eslint-disable-next-line require-yield
	*layout() {
		const inlineItems = this.#node.inlineItemsData;

		// Nothing that produces a line box (no items, or only open/close tags):
		// the containing block sizes itself from the browser measurement.
		if (!inlineItems?.items?.length || !hasContentItems(inlineItems.items)) {
			return this.#buildEmptyFragment();
		}

		// Guard: insufficient space for even one line → zero-height continuation
		if (this.#insufficientSpace()) return this.#buildInsufficientSpaceFragment();

		const contentRemains = this.#layoutLines();
		// Slow path may signal "no lines fit at this point in the fragmentainer" by
		// returning null — produce the same zero-height continuation as the guard above.
		if (contentRemains === null) return this.#buildInsufficientSpaceFragment();
		return this.#buildOutput(contentRemains);
	}

	#buildEmptyFragment() {
		const fragment = new Fragment(this.#node, 0);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;
		return { fragment, breakToken: null };
	}

	/**
	 * Block space for lines, given the extent of the first one. Ancestors
	 * reserve their block-end insets on every fragmentainer, so at the start of
	 * one, a first line that finds no room takes that space.
	 */
	#availableBlockSpace(lineExtent) {
		const { availableBlockSize, isAtFragmentainerStart, fragmentainerBlockSize, blockOffsetInFragmentainer } =
			this.#constraintSpace;
		return isAtFragmentainerStart && availableBlockSize < lineExtent
			? fragmentainerBlockSize - blockOffsetInFragmentainer
			: availableBlockSize;
	}

	/** Whether another break would give the lines no more room. */
	#mustPlaceLine() {
		const { blockOffsetInFragmentainer, isAtFragmentainerStart, isLastResort } = this.#constraintSpace;
		return (isAtFragmentainerStart && blockOffsetInFragmentainer <= 0) || isLastResort;
	}

	#insufficientSpace() {
		const lineHeight = this.#node.lineHeight || DEFAULT_OVERFLOW_THRESHOLD;
		return this.#availableBlockSpace(lineHeight) < lineHeight && !this.#mustPlaceLine();
	}

	#buildInsufficientSpaceFragment() {
		const fragment = new Fragment(this.#node, 0, []);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;
		const inlineToken = new InlineBreakToken(this.#node);
		inlineToken.itemIndex = this.#itemIndex;
		inlineToken.textOffset = this.#textOffset;
		fragment.breakToken = inlineToken;
		return { fragment, breakToken: inlineToken };
	}

	/**
	 * Block extent of `count` line boxes starting at `first`. Line boxes tile
	 * their containing block, so a run of them is the sum of its own advances
	 * — never a line count times one nominal height, which is wrong for every
	 * line that carries something taller than the strut.
	 */
	#extentOf(first, count) {
		let extent = 0;
		for (let i = 0; i < count; i++) extent += this.#lineExtent(first + i);
		return extent;
	}

	#lineExtent(index) {
		const extent = this.#lineExtents[index];
		return extent > 0 ? extent : this.#node.lineHeight || DEFAULT_OVERFLOW_THRESHOLD;
	}

	/**
	 * Lines to leave for the next fragmentainer, so that the text after an
	 * out-of-flow box has its widows when it does not all fit here.
	 */
	#widowLines(spaceAfter) {
		const { linesAfter, fragmentationType } = this.#constraintSpace;
		if (linesAfter === 0 || spaceAfter < 0 || fragmentationType === FRAGMENTATION_NONE) return 0;
		if (linesAfter * (this.#node.lineHeight || DEFAULT_OVERFLOW_THRESHOLD) <= spaceAfter) return 0;
		const missing = (this.#node.widows || 2) - linesAfter;
		return missing > 0 && this.#remainingLines - missing >= this.#orphans ? missing : 0;
	}

	/** Lines needed here before a break, none when the text before has them all and ends its line. */
	get #orphans() {
		const { linesBefore, openLine } = this.#constraintSpace;
		return Math.max(openLine > 0 ? 1 : 0, (this.#node.orphans || 2) - linesBefore);
	}

	#layoutLines() {
		const inlineItems = this.#node.inlineItemsData;
		const measurer = this.#node.measurer;
		const lineHeight = this.#node.lineHeight || DEFAULT_OVERFLOW_THRESHOLD;

		const measured = this.#node.measureLines();
		// Mixed content: anonymous blocks lack a contentBoxExtent, so a lone atomic
		// line falls back to its measured ink block size (which includes nested
		// atomic elements) instead of collapsing to the strut.
		const loneAtomic = measured.count === 1 && inlineItems.textContent.trim() === "\uFFFC";
		const axes = this.#node.context?.axes ?? HORIZONTAL_AXES;
		const contentBlockSize = measured.count ? 0 : axes.blockSize(this.#node.contentRect);
		const extent =
			this.#node.contentBoxExtent ?? (loneAtomic ? measured.inkBlockSizes[0] : null);
		this.#lineExtents = computeLineExtents(measured, lineHeight, extent);
		const { openLine } = this.#constraintSpace;
		if (openLine > this.#lineExtent(0)) this.#lineExtents[0] = openLine;
		const accurateLineHeight = measured.lineHeight > 0 ? measured.lineHeight : lineHeight;
		const totalLines =
			measured.count > 0 ? measured.count : Math.round(contentBlockSize / accurateLineHeight);

		// Which line the break token resumes on (for continuation fragments).
		// The token's character is snapped to a measured line start rather
		// than divided by a nominal line height, so lines of differing extent
		// do not accumulate an error in the resume index.
		let resumeLine = 0;
		let boundaries;
		if (this.#textOffset > 0 && measured.offsets) {
			const { offsets } = measured;
			resumeLine = offsets.findLastIndex(offset => offset !== null && offset <= this.#textOffset);
			const lineStart = skipLeadingCollapsibleSpace(inlineItems.items, inlineItems.textContent, offsets[resumeLine]);
			// The text can resume on any of the unmeasured lines that follow.
			if (Number.isNaN(offsets[resumeLine + 1]) && lineStart < this.#textOffset) throw unmeasuredLine();
		} else if (this.#textOffset > 0) {
			// Resume and break probes share one set of viewport coordinates.
			boundaries = this.#node.lineBoundaries();
			const loc = findItemAtOffset(this.#node.measuredItems, this.#textOffset);
			if (loc) {
				const center = measurer.charBlockCenter(loc.item.domNode, loc.localOffset);
				resumeLine = lineIndexAtCenter(boundaries, center);
			} else {
				// The token resumes at a box that starts its line: an atomic inline
				// or a `<br>`, which has no glyph to snap.
				const box = findBoxAtOffset(inlineItems.items, this.#textOffset);
				if (box) {
					const center = measurer.boxBlockCenter(box.element ?? box.domNode);
					resumeLine = lineIndexAtCenter(boundaries, center);
				}
			}
		}
		this.#consumedLines = Math.min(Math.max(0, resumeLine), totalLines);
		const availableBlockSpace = this.#availableBlockSpace(this.#lineExtent(this.#consumedLines));
		this.#remainingLines = totalLines - this.#consumedLines;
		const remainingHeight = this.#extentOf(this.#consumedLines, this.#remainingLines);

		const maxLines = this.#remainingLines - this.#widowLines(availableBlockSpace - remainingHeight);

		if (remainingHeight <= availableBlockSpace && maxLines === this.#remainingLines) {
			// FAST PATH — all remaining line boxes fit. Range bounds describe
			// glyph ink, not the line-box extent, so the measured count above is
			// still required even though no break offset needs to be found.
			this.#blockOffset = remainingHeight;
			if (this.#remainingLines < 1) {
				this.#remainingLines = 1;
				this.#blockOffset = this.#lineExtent(this.#consumedLines);
			}

			for (let i = 0; i < this.#remainingLines; i++) {
				this.#lineFragments.push(new Fragment(null, this.#lineExtent(this.#consumedLines + i)));
			}

			// Consume everything
			this.#itemIndex = inlineItems.items.length;
			this.#textOffset = inlineItems.textContent.length;
			return false;
		}

		// SLOW PATH — content breaks. Walk the same per-line extents the fast
		// path sums, so the modelled size of a run of lines does not depend on
		// how much room it was offered.
		let fittingLines = 0;
		let fittingExtent = 0;
		while (fittingLines < maxLines) {
			const next = fittingExtent + this.#lineExtent(this.#consumedLines + fittingLines);
			if (next > availableBlockSpace) break;
			fittingExtent = next;
			fittingLines += 1;
		}
		const minLines = this.#remainingLines > 0 && this.#mustPlaceLine() ? 1 : 0;
		let linesToPlace = Math.max(minLines, Math.min(this.#remainingLines, fittingLines));

		// Orphans/widows (CSS Fragmentation §4.4 Rule 3)
		if (linesToPlace < this.#remainingLines && this.#constraintSpace.fragmentationType !== FRAGMENTATION_NONE) {
			const orphans = this.#orphans;
			const widows = Math.max(1, (this.#node.widows || 2) - this.#constraintSpace.linesAfter);
			// The lines between two breaks come after one and before the other.
			const minimum = this.#consumedLines > 0 ? Math.max(orphans, widows) : orphans;
			if (linesToPlace < minimum) {
				this.#breakScore = BreakScore.VIOLATING_ORPHANS_WIDOWS;
			} else if (this.#remainingLines - linesToPlace < widows) {
				// With too few lines for both, Blink keeps the orphans and does not
				// count the missing widows as a violation.
				linesToPlace = Math.max(this.#remainingLines - widows, orphans);
			}
		}

		if (linesToPlace <= 0 && !this.#mustPlaceLine()) {
			// Signal to *layout(): no lines fit at this point in the fragmentainer
			// → caller should produce a zero-height continuation fragment.
			return null;
		}

		for (let i = 0; i < linesToPlace; i++) {
			this.#lineFragments.push(new Fragment(null, this.#lineExtent(this.#consumedLines + i)));
		}
		this.#blockOffset = this.#extentOf(this.#consumedLines, linesToPlace);

		if (linesToPlace >= this.#remainingLines) {
			this.#itemIndex = inlineItems.items.length;
			this.#textOffset = inlineItems.textContent.length;
			return false;
		}
		const breakLineIndex = this.#consumedLines + linesToPlace;
		let breakFlatOffset = measured.offsets ? measured.offsets[breakLineIndex] : measurer.offsetAtLine(
			this.#node.measuredItems,
			boundaries ?? this.#node.lineBoundaries(),
			breakLineIndex,
		);
		if (Number.isNaN(breakFlatOffset)) throw unmeasuredLine();
		if (breakFlatOffset == null || breakFlatOffset <= this.#textOffset) {
			// No text offset covers the break, as in a run of atomic inlines or a
			// native pseudo that wraps, so the run cannot be split. A continuation
			// starts as high as it can already, so it is placed here and overflows:
			// refusing it would stall the fragmentation loop.
			if (!this.#isContinuation && !this.#mustPlaceLine()) return null;
			for (let i = linesToPlace; i < this.#remainingLines; i++) {
				this.#lineFragments.push(new Fragment(null, this.#lineExtent(this.#consumedLines + i)));
			}
			this.#blockOffset = remainingHeight;
			this.#itemIndex = inlineItems.items.length;
			this.#textOffset = inlineItems.textContent.length;
			return false;
		}

		// Advance past a leading collapsed space so page N+1 doesn't
		// start with one, and flag a trailing collapsed space so the
		// render layer trims it off page N (Chromium parity — see
		// references/chromium-inline-break-token-findings.md).
		breakFlatOffset = skipLeadingCollapsibleSpace(
			inlineItems.items,
			inlineItems.textContent,
			breakFlatOffset,
		);
		this.#hasTrailingCollapsibleSpace = hasTrailingCollapsibleSpace(
			inlineItems.items,
			inlineItems.textContent,
			breakFlatOffset,
		);

		const pos = advanceToOffset(inlineItems.items, breakFlatOffset, inlineItems.textContent.length);
		this.#itemIndex = pos.itemIndex;
		this.#textOffset = pos.textOffset;
		return true;
	}

	#buildOutput(contentRemains) {
		const inlineItems = this.#node.inlineItemsData;
		const fragment = new Fragment(this.#node, this.#blockOffset, this.#lineFragments);
		fragment.inlineSize = this.#constraintSpace.availableInlineSize;

		// Produce inline break token if content remains.
		// Skip trailing non-content items (close tags, whitespace-only text, BRs)
		// so we don't create a break token for insignificant trailing content.
		let actuallyRemains = false;
		if (contentRemains && this.#itemIndex < inlineItems.items.length) {
			for (let j = this.#itemIndex; j < inlineItems.items.length; j++) {
				const item = inlineItems.items[j];
				if (item.type === INLINE_ATOMIC) {
					actuallyRemains = true;
					break;
				}
				if (item.type === INLINE_TEXT) {
					const text = inlineItems.textContent.slice(
						Math.max(item.startOffset, this.#textOffset),
						item.endOffset,
					);
					if (hasNonCollapsibleText(text)) {
						actuallyRemains = true;
						break;
					}
				}
			}
			if (!actuallyRemains) {
				// Only insignificant content remains — consume everything
				this.#itemIndex = inlineItems.items.length;
				this.#textOffset = inlineItems.textContent.length;
			}
		}

		if (actuallyRemains) {
			const inlineToken = new InlineBreakToken(this.#node);
			inlineToken.itemIndex = this.#itemIndex;
			inlineToken.textOffset = this.#textOffset;
			inlineToken.hasTrailingCollapsibleSpace = this.#hasTrailingCollapsibleSpace;

			const hyphen = computeHyphenation(
				inlineItems.items,
				inlineItems.textContent,
				this.#textOffset,
			);
			if (hyphen) {
				inlineToken.isHyphenated = true;
				inlineToken.hyphenateCharacter = hyphen;
			}

			fragment.breakToken = inlineToken;
		}

		return {
			fragment,
			breakToken: fragment.breakToken || null,
			breakScore: actuallyRemains ? this.#breakScore : BreakScore.PERFECT,
		};
	}
}

function unmeasuredLine() {
	return new UnmeasuredError("No offset was measured for the line at the break", { allOffsets: true });
}
