export const FRAGMENTATION_NONE = "none";
export const FRAGMENTATION_PAGE = "page";
export const FRAGMENTATION_COLUMN = "column";
export const FRAGMENTATION_REGION = "region";

/**
 * Constraint space for a fragmentainer.
 * Numeric sizes and offsets are in CSS pixels.
 *
 * @returns {ConstraintSpace} Fragmentainer constraint space
 */
export class ConstraintSpace {
	/**
	 * @param {object} [options]
	 * @param {number} [options.availableInlineSize] - For a child that `layoutNode()` measures, an
	 *   auto inline size shrinks to fit it, and percentages resolve against it.
	 * @param {number|null} [options.fixedInlineSize] - Border-box inline size the node is measured
	 *   and laid out at, in place of the one its style gives. The boxes inside it do not inherit it.
	 * @param {number|null} [options.fixedBlockSize] - Border-box block size of a fragment that a hook
	 *   asks for, in place of the one its content gives. It does not apply to one that breaks.
	 * @param {number|null} [options.percentageInlineSize] - For a child that `layoutNode()` measures,
	 *   the size that percentages resolve against in place of `availableInlineSize`.
	 * @param {number|null} [options.percentageBlockSize] - The same for the block axis. Defaults to
	 *   `availableBlockSize` for a child that is not fragmented.
	 * @param {unknown} [options.data] - Passed to the handler that lays the node out.
	 * @param {number} [options.availableBlockSize] - Remaining block space for this layout pass.
	 * @param {number} [options.fragmentainerBlockSize] - Full block size before subtracting the offset.
	 * @param {number} [options.blockOffsetInFragmentainer] - Block space already consumed.
	 * @param {number} [options.containingBlockOffset] - Block offset in the fragmentainer where the
	 *   nearest containing block for absolutely positioned descendants begins.
	 * @param {number} [options.collapsedMarginStart] - Child margin above the box, collapsed through its block-start.
	 * @param {"none"|"page"|"column"|"region"} [options.blockFragmentationType]
	 * @param {boolean} [options.isNewFormattingContext]
	 * @param {number} [options.reservedBlockStart] - Space reserved by handlers at the block start.
	 * @param {number} [options.reservedBlockEnd] - Space reserved by handlers at the block end.
	 * @param {string|null} [options.cssInlineSize]
	 * @param {string|null} [options.cssBlockSize]
	 * @param {number} [options.fragmentainerContentStart] - Block offset at which content can start after leading margins and insets.
	 * @param {boolean} [options.isAtFragmentainerStart] - Whether nothing precedes this space in its
	 *   fragmentainer, so the next one has no more room to offer. Defaults to what the offsets say,
	 *   and to `true` when unfragmented, where there is no next one.
	 * @param {boolean} [options.isBreakBeforeTaken] - Whether the flow already broke before this box,
	 *   which uses up the `break-before` and `page` values of its first in-flow child.
	 * @param {boolean} [options.isAtTableBreak] - Whether the table this box is in broke right above it.
	 * @param {boolean} [options.isLastResort] - Whether another break would give the box no more room, so
	 *   it places something even where nothing fits.
	 * @param {number} [options.bodyMarginBlockStart]
	 * @param {boolean} [options.isFullyReserved]
	 * @param {{ delta: number|null, ends: number[], pushedSides: Set<string> }|null} [options.floatContext]
	 * @param {number} [options.collapsedThrough] - Child's block-start margin already collapsed through to an ancestor.
	 * @param {number} [options.linesBefore] - Lines of the same paragraph above in this fragmentainer,
	 *   when an out-of-flow box divides its text.
	 * @param {number} [options.openLine] - Block size of the line above that this text continues, likewise.
	 * @param {number} [options.linesAfter] - Lines of the same paragraph after this text, likewise.
	 */
	constructor(options) {
		// The sizes of the node in the space a handler receives are not enumerable, so the copy leaves them out.
		const {
			availableInlineSize = 0,
			fixedInlineSize = null,
			fixedBlockSize = null,
			percentageInlineSize = null,
			percentageBlockSize = null,
			data = null,
			fragmentainerBlockSize = 0,
			blockOffsetInFragmentainer = 0,
			containingBlockOffset = 0,
			collapsedMarginStart = 0,
			// Zero can mean ancestor insets consumed the remaining space.
			availableBlockSize = Math.max(0, fragmentainerBlockSize - blockOffsetInFragmentainer),
			blockFragmentationType = FRAGMENTATION_NONE,
			isNewFormattingContext = false,
			reservedBlockStart = 0,
			reservedBlockEnd = 0,
			cssInlineSize = null,
			cssBlockSize = null,
			fragmentainerContentStart = 0,
			isAtFragmentainerStart = blockFragmentationType === FRAGMENTATION_NONE ||
				blockOffsetInFragmentainer <= fragmentainerContentStart,
			isBreakBeforeTaken = false,
			isAtTableBreak = false,
			isLastResort = false,
			bodyMarginBlockStart = 0,
			isFullyReserved = false,
			floatContext = null,
			collapsedThrough = 0,
			linesBefore = 0,
			openLine = 0,
			linesAfter = 0,
		} = options instanceof ConstraintSpace ? { ...options } : options ?? {};
		this.availableInlineSize = availableInlineSize;
		this.fixedInlineSize = fixedInlineSize;
		this.fixedBlockSize = fixedBlockSize;
		this.percentageInlineSize = percentageInlineSize;
		this.percentageBlockSize = percentageBlockSize;
		this.data = data;
		this.availableBlockSize = availableBlockSize;
		this.fragmentainerBlockSize = fragmentainerBlockSize;
		this.blockOffsetInFragmentainer = blockOffsetInFragmentainer;
		this.containingBlockOffset = containingBlockOffset;
		this.collapsedMarginStart = collapsedMarginStart;
		this.blockFragmentationType = blockFragmentationType;
		this.isNewFormattingContext = isNewFormattingContext;
		this.reservedBlockStart = reservedBlockStart;
		this.reservedBlockEnd = reservedBlockEnd;
		/** Body margin-block-start for first-page collapsing (0 on non-first pages). */
		this.bodyMarginBlockStart = bodyMarginBlockStart;
		// Leading margins and ancestor insets leave no content to break after.
		this.fragmentainerContentStart = fragmentainerContentStart;
		this.isAtFragmentainerStart = isAtFragmentainerStart;
		this.isBreakBeforeTaken = isBreakBeforeTaken;
		this.isAtTableBreak = isAtTableBreak;
		this.isLastResort = isLastResort;
		/**
		 * Whether handlers reserved the whole fragmentainer. The root then only
		 * passes its children to them and leaves the first one that stays in flow,
		 * with what follows it, for the next fragmentainer.
		 */
		this.isFullyReserved = isFullyReserved;
		/** Original CSS inline size string (e.g. "65mm") for browser-native unit conversion. */
		this.cssInlineSize = cssInlineSize;
		/** Original CSS block size string (e.g. "181mm") for browser-native unit conversion. */
		this.cssBlockSize = cssBlockSize;
		/** Shared float state for the enclosing block formatting context on this fragmentainer. */
		this.floatContext = floatContext;
		/** Block-start margin collapsed through from this box into its parent. */
		this.collapsedThrough = collapsedThrough;
		this.linesBefore = linesBefore;
		this.openLine = openLine;
		this.linesAfter = linesAfter;
	}

	/**
	 * Copy the space for a child, keeping the fragmentation constraints and
	 * clearing the parent's fixed sizes before applying overrides.
	 *
	 * @param {ConstructorParameters<typeof ConstraintSpace>[0]} [overrides]
	 * @returns {ConstraintSpace} The child's constraint space.
	 */
	forChild(overrides = {}) {
		return new ConstraintSpace({ ...this, fixedInlineSize: null, fixedBlockSize: null, ...overrides });
	}
}
