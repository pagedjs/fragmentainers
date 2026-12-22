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
	 * @param {number} [options.availableInlineSize]
	 * @param {number} [options.availableBlockSize] - Remaining block space for this layout pass.
	 * @param {number} [options.fragmentainerBlockSize] - Full block size before subtracting the offset.
	 * @param {number} [options.blockOffsetInFragmentainer] - Block space already consumed.
	 * @param {"none"|"page"|"column"|"region"} [options.fragmentationType]
	 * @param {boolean} [options.isNewFormattingContext]
	 * @param {number} [options.reservedBlockStart] - Space reserved by handlers at the block start.
	 * @param {number} [options.reservedBlockEnd] - Space reserved by handlers at the block end.
	 * @param {string|null} [options.cssInlineSize]
	 * @param {string|null} [options.cssBlockSize]
	 * @param {number} [options.fragmentainerContentStart] - Block offset at which content can start after leading margins and insets.
	 */
	constructor({
		availableInlineSize = 0,
		fragmentainerBlockSize = 0,
		blockOffsetInFragmentainer = 0,
		// Zero can mean ancestor insets consumed the remaining space.
		availableBlockSize = Math.max(0, fragmentainerBlockSize - blockOffsetInFragmentainer),
		fragmentationType = FRAGMENTATION_NONE,
		isNewFormattingContext = false,
		reservedBlockStart = 0,
		reservedBlockEnd = 0,
		cssInlineSize = null,
		cssBlockSize = null,
		fragmentainerContentStart = 0,
	} = {}) {
		this.availableInlineSize = availableInlineSize;
		this.availableBlockSize = availableBlockSize;
		this.fragmentainerBlockSize = fragmentainerBlockSize;
		this.blockOffsetInFragmentainer = blockOffsetInFragmentainer;
		this.fragmentationType = fragmentationType; // "none" | "page" | "column"
		this.isNewFormattingContext = isNewFormattingContext;
		this.reservedBlockStart = reservedBlockStart;
		this.reservedBlockEnd = reservedBlockEnd;
		/** Body margin-block-start for first-page collapsing (0 on non-first pages). */
		this.bodyMarginBlockStart = 0;
		// Leading margins and ancestor insets leave no content to break after.
		this.fragmentainerContentStart = fragmentainerContentStart;
		/**
		 * Whether handlers reserved the whole fragmentainer. The root then only
		 * offers its children to them and leaves the first unclaimed one, with
		 * what follows it, for the next fragmentainer.
		 */
		this.isFullyReserved = false;
		/** Original CSS inline size string (e.g. "65mm") for browser-native unit conversion. */
		this.cssInlineSize = cssInlineSize;
		/** Original CSS block size string (e.g. "181mm") for browser-native unit conversion. */
		this.cssBlockSize = cssBlockSize;
	}
}
