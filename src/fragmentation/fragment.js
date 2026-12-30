import {
	findChildBreakToken,
	isContinuation,
	BREAK_TOKEN_BLOCK,
	BREAK_TOKEN_INLINE,
	DEFAULT_HYPHEN,
	splitValue,
} from "./tokens.js";
import {
	INLINE_TEXT,
	INLINE_CONTROL,
	INLINE_OPEN_TAG,
	INLINE_CLOSE_TAG,
	INLINE_ATOMIC,
} from "../measurement/collect-inlines.js";
import { isPseudoElement } from "../measurement/passes/pseudo-elements.js";
import { closesAroundEmptyInlineWithin, emptyInlineIsWithin } from "./inline-break.js";
import { ensureFlowContext } from "./flow-context.js";
import { isMonolithic } from "../layout/layout-helpers.js";
import { CloneMap } from "./clone-map.js";
import { isList, isListItem, listItems, listStart } from "./list-numbers.js";
import { hideRepeated, joinSplits, numberIds } from "./split-elements.js";
import { removeTypedAttribute, setTypedAttribute } from "../styles/typed-attr.js";

/** @import { LayoutNode } from "../layout/layout-node-base.js" */
/** @import { PageConstraints } from "../resolvers/page-resolver.js" */
/** @import { RegionConstraints } from "../resolvers/region-resolver.js" */
/** @import { CounterSnapshot } from "./counter-state.js" */
/** @import { BreakToken } from "./tokens.js" */
/** @import { SpanningCell } from "../layout/table-grid.js" */

/**
 * The output of a layout algorithm — a positioned fragment.
 * Represents the portion of a CSS box that belongs to exactly one fragmentainer.
 *
 * @returns {Fragment} Positioned fragment
 */
export class Fragment {
	/**
	 * @param {LayoutNode|null} node - Source layout node, or null for a line fragment
	 * @param {number} blockSize - Fragment block size in CSS pixels
	 * @param {Fragment[]} [childFragments] - Child fragments
	 */
	constructor(node, blockSize, childFragments = []) {
		this.node = node;
		this.blockSize = blockSize;
		this.inlineSize = 0;
		this.childFragments = childFragments;
		/** @type {BreakToken|null} */
		this.breakToken = null;
		/** @type {PageConstraints|RegionConstraints|{contentArea: {inlineSize: number, blockSize: number}}|null} */
		this.constraints = null;
		/** @type {{columnWidth: number, columnGap: number, columnCount: number, columnHeight: number, rowStarts: number[]}|null} */
		this.multicolData = null;
		/**
		 * Table broken across fragmentainers only: its used inline size and
		 * column widths, in CSS pixels. A null column has no width of its own.
		 * @type {{inlineSize: number, columnWidths: Array<number|null>}|null}
		 */
		this.tableData = null;
		/**
		 * Table row only: cells spanning in from rows on earlier fragmentainers.
		 * @type {SpanningCell[]}
		 */
		this.spanningCells = [];
		this.isRepeated = false;
		this.truncateMarginBlockStart = false;
		this.truncateMarginBlockEnd = false;
		this.isBlank = false;
		/**
		 * Counter state at the end of this fragmentainer.
		 * @type {CounterSnapshot|null}
		 */
		this.counterState = null;
		/**
		 * Value of the CSS `page` counter.
		 * @type {number|null}
		 */
		this.page = null;
		/**
		 * Total page count once page layout completes.
		 * @type {number|null}
		 */
		this.pages = null;
		/**
		 * Root fragments: the text of each materialized pseudo whose `content`
		 * holds counters or custom properties, by its source element.
		 * @type {Map<Element, string>|null}
		 */
		this.pseudoTexts = null;
		this.flowSnapshots = [];
		this.pushedBreakMark = 0;
		/**
		 * Fragmentainer root only: measurement resume point used when laying out
		 * this fragmentainer, or null while measurement held everything.
		 * @type {{ breakToken: BreakToken|null, counters: CounterSnapshot|null }|null}
		 */
		this.resumePoint = null;
		/**
		 * Fragmentainer root only: what each handler removed and returned for
		 * this fragmentainer.
		 * @type {Map<import("../handlers/handler.js").LayoutHandler, import("../handlers/registry.js").HandlerPlacement>|null}
		 */
		this.handlerPlacements = null;
		/**
		 * Fragmentainer root only: block-start space handlers reserved, in CSS
		 * pixels. The content is composed after it.
		 */
		this.reservedBlockStart = 0;
		/**
		 * Page root only: the fixed boxes of the flow, or null for none. Every
		 * page repeats them but a blank one, which only passes them on.
		 * @type {import("./fixed-boxes.js").FixedBox[]|null}
		 */
		this.fixedBoxes = null;
		this.flowFragments = null;
		this.isFirst = false;
		this.blockOffset = 0;
		/**
		 * Offset of the box in its page or column, in CSS pixels. Null for one a
		 * handler laid out itself.
		 * @type {number|null}
		 */
		this.fragmentainerBlockOffset = null;
		/**
		 * The part of `blockSize` between the content of a split box and the end
		 * of the fragmentainer, which the clone takes as padding.
		 */
		this.blockEndFill = 0;
		this.isLast = false;
		this.isFloat = false;
		/** Whether the box is absolutely positioned and takes no space in its container. */
		this.isAbsolute = !!node?.isAbsolutelyPositioned;
		this.needsBlockClip = false;
		/** CSS Fragmentation §5.3: each fragment occupies a slice of the specified block size. */
		this.hasFixedBlockSize = false;
		/** Whether the content of the box ends here, past the box's minimum block size. */
		this.isPastMinimum = false;
		/** The part of `blockSize` that is a child's margin above the box. */
		this.collapsedMarginStart = 0;
		/**
		 * Children that are fixed, or that handlers moved or removed, with the
		 * space each was offered. They have no child fragment.
		 * @type {{ node: LayoutNode, constraintSpace: ConstraintSpace }[]}
		 */
		this.removedChildren = [];
		/** Whether a handler set `blockSize`, which the clone then takes. */
		this.isBlockSizeSet = false;
		/**
		 * CSS `inline-size` for the width a handler set, or null.
		 * @type {number|null}
		 */
		this.cssInlineSize = null;
		/**
		 * First fragmentainer's root only: the block-start margin its container
		 * renders so the body margin reads as collapsed with the first child's.
		 * @type {number|null}
		 */
		this.bodyMarginOffset = null;
		/**
		 * Grid item on a continuation of its container: the `grid-row-start` /
		 * `grid-row-end` lines it takes once the rows left on earlier
		 * fragmentainers are dropped. Null keeps the item's own placement.
		 * @type {number|null}
		 */
		this.gridRowStart = null;
		/** @type {number|null} */
		this.gridRowEnd = null;
	}

	/**
	 * Check if this fragment has block-level child fragments (not line fragments).
	 * Line fragments have node === null.
	 */
	get hasBlockChildren() {
		return this.childFragments.length > 0 && this.childFragments.some((f) => f.node !== null);
	}

	/**
	 * Build this fragment's cloned DOM into a new DocumentFragment.
	 * Top-level entry point for composition.
	 *
	 * @param {BreakToken|null} inputBreakToken - break token from the previous fragmentainer
	 * @returns {DocumentFragment}
	 */
	build(inputBreakToken) {
		// The root node's flow owns the clone→source map for this build.
		// Child nodes need no context of their own for composition.
		const cloneMap = this.node ? ensureFlowContext(this.node).cloneMap : new CloneMap();
		const docFragment = document.createDocumentFragment();
		if (this.multicolData) {
			this.#buildMulticol(inputBreakToken, docFragment, cloneMap);
			joinSplits(cloneMap);
			writePseudoTexts(docFragment, this.pseudoTexts, cloneMap);
			return docFragment;
		}
		for (const child of this.childFragments) {
			if (!child.node) continue;
			const childInputBT = findChildBreakToken(inputBreakToken, child.node);
			child.#buildInto(childInputBT, docFragment, cloneMap, fragmentNumber(inputBreakToken));
		}
		joinSplits(cloneMap);
		writePseudoTexts(docFragment, this.pseudoTexts, cloneMap);
		return docFragment;
	}

	/**
	 * Build this fragment's cloned DOM into a parent element.
	 * Recursive workhorse — dispatches to type-specific builders.
	 *
	 * @param {BreakToken|null} inputBreakToken
	 * @param {Element} parentEl
	 * @param {CloneMap} cloneMap
	 * @param {number} [parentNumber] - One-based fragment number of the parent box
	 */
	#buildInto(inputBreakToken, parentEl, cloneMap, parentNumber = 1) {
		if (rendersNothing(this, inputBreakToken)) return;

		// A done token (isAtBlockEnd) means this box's own extent finished on an
		// earlier fragmentainer in a parallel flow — a completed table cell, flex
		// item or grid item, or a fixed-size box whose content overflows its
		// block-end (§2.1). Its extent must not be re-rendered, but its box has
		// to stay: dropping it would collapse the track it holds and shift the
		// siblings that do continue. Overflowing content still continuing is
		// built into it as overflow of a box with no extent of its own.
		if (inputBreakToken?.type === BREAK_TOKEN_BLOCK && inputBreakToken.isAtBlockEnd && !this.multicolData) {
			const emptied = cloneSource(this.node.element, false);
			this.#applySplitAttributes(emptied, inputBreakToken, cloneMap);
			if (this.node.hasOrthogonalFlow) emptied.setAttribute("data-orthogonal", "");
			this.#applyListStart(emptied, inputBreakToken);
			cloneMap.track(emptied, this.node.element);
			if (this.childFragments.length > 0) {
				this.#buildChildren(emptied, inputBreakToken, cloneMap);
			}
			// A box that finished keeps its last token, whose number does not
			// advance with the page.
			if (!emptied.hasChildNodes()) numberIds(emptied, parentNumber);
			// The override sheet zeroes the box's extent, margins, borders and
			// shadow off this attribute (CSS Fragmentation §2.1).
			emptied.setAttribute("data-past-block-end", "");
			parentEl.appendChild(emptied);
			return;
		}

		const node = this.node;

		if (!node.element && !node.isInlineNode) {
			// Flow threads: structural nodes carry descendants but no box to clone.
			this.#buildChildren(parentEl, inputBreakToken, cloneMap);
		} else if (this.multicolData) {
			this.#buildMulticol(inputBreakToken, parentEl, cloneMap);
		} else if (node.isInlineNode) {
			this.#buildInline(inputBreakToken, parentEl, cloneMap, parentNumber);
		} else if (
			this.hasBlockChildren ||
			this.removedChildren.length > 0 ||
			this.spanningCells.length > 0 ||
			this.breakToken?.childBreakTokens.length > 0
		) {
			const el = cloneSource(node.element, false);
			this.#applySplitAttributes(el, inputBreakToken, cloneMap);
			this.#applyHandlerSize(el, inputBreakToken);
			if (this.truncateMarginBlockStart) el.setAttribute("data-truncate-margin", "");
			if (this.truncateMarginBlockEnd) el.setAttribute("data-truncate-margin-end", "");
			if (/^table-(header|footer)-group$/.test(node.display) && !node.isTableHeaderGroup && !node.isTableFooterGroup) {
				el.setAttribute("data-table-body-group", "");
			}
			this.#applyListStart(el, inputBreakToken);
			this.#buildChildren(el, inputBreakToken, cloneMap, fragmentNumber(inputBreakToken), parentNumber);
			cloneMap.track(el, node.element);
			if (this.isRepeated) this.#markRepeated(el, parentNumber);
			if (node.isTable && consumedBlockSize(inputBreakToken) > 0 && !this.needsBlockClip) {
				// A table's specified height is a minimum for the whole table, not
				// for each reconstructed continuation fragment (CSS2 §17.5.3).
				el.setAttribute("data-table-continuation", "");
				this.#hideTableEdgeSpacing(el);
				parentEl.appendChild(el);
			} else if (this.isPastMinimum && consumedBlockSize(inputBreakToken) > 0) {
				// With a fixed size the last child's margin would stay inside the
				// box (CSS2 §8.3.1).
				el.setAttribute("data-past-minimum", "");
				parentEl.appendChild(el);
			} else if (
				this.hasFixedBlockSize &&
				(consumedBlockSize(inputBreakToken) > 0 ||
					!!this.breakToken?.continuesOwnBox ||
					(!!this.breakToken && !node.hasExplicitBlockSize))
			) {
				// A continuation of a fixed-size box with content shows the rest
				// of that block-size (§5.3), with its content — and any overflow
				// of it (§2.1) — laid out from the top of the continuation.
				this.#appendSizedFragment(el, parentEl, inputBreakToken);
			} else if (this.needsBlockClip) {
				if (node.boxDecorationBreak === "clone" && !isMonolithic(node)) {
					this.#appendSizedFragment(el, parentEl, inputBreakToken);
				} else {
					this.#appendWithBlockSlice(el, parentEl, inputBreakToken);
				}
			} else {
				parentEl.appendChild(el);
			}
		} else if (this.childFragments.length === 0 && this.needsBlockClip && (node.isGridContainer || !isMonolithic(node))) {
			// The rest of a box whose block-size outran the fragmentainer after
			// all its content was placed (CSS Fragmentation §5.3): an empty box
			// showing only this fragment's slice of the decorations.
			const el = cloneSource(node.element, false);
			this.#applySplitAttributes(el, inputBreakToken, cloneMap);
			cloneMap.track(el, node.element);
			// The wrapper of a slice would become a cell of its own in the row.
			if (node.boxDecorationBreak === "clone" || node.isTableCell) {
				this.#appendSizedFragment(el, parentEl, inputBreakToken);
			} else {
				this.#appendWithBlockSlice(el, parentEl, inputBreakToken);
			}
		} else {
			const el = cloneSource(node.element, true);
			if (node.hasOrthogonalFlow) el.setAttribute("data-orthogonal", "");
			this.#applySplitAttributes(el, inputBreakToken, cloneMap);
			this.#applyHandlerSize(el, inputBreakToken);
			if (this.truncateMarginBlockStart) el.setAttribute("data-truncate-margin", "");
			if (this.truncateMarginBlockEnd) el.setAttribute("data-truncate-margin-end", "");
			cloneMap.trackDeep(el, node.element);
			if (this.isRepeated) {
				this.#markRepeated(el, parentNumber);
			} else {
				if (isContinuation(inputBreakToken)) numberIds(el, fragmentNumber(inputBreakToken));
			}
			if (this.needsBlockClip) {
				this.#appendWithBlockSlice(el, parentEl, inputBreakToken);
			} else {
				parentEl.appendChild(el);
			}
		}
	}

	/**
	 * Build the block-level child fragments into the clone of this box.
	 *
	 * @param {Element} el
	 * @param {BreakToken|null} inputBreakToken
	 * @param {CloneMap} cloneMap
	 * @param {number} [number] - One-based fragment number of this box
	 * @param {number} [parentNumber] - One-based fragment number of its parent
	 */
	#buildChildren(
		el,
		inputBreakToken,
		cloneMap,
		number = fragmentNumber(inputBreakToken),
		parentNumber = number,
	) {
		if (this.tableData) appendTableColumns(el, this.tableData);
		// Grid rows and flex lines are anonymous: several child fragments can
		// share this node, and each must take its own token.
		const taken = inputBreakToken ? new Set() : null;
		for (const child of this.childFragments) {
			if (!child.node) continue;
			this.#buildSpanningCells(child.node, el, cloneMap, parentNumber);
			if (
				child.node.element &&
				!shouldBuildPseudo(child.node.element, inputBreakToken, this.breakToken)
			) {
				continue;
			}
			const childInputBT = findChildBreakToken(inputBreakToken, child.node, taken);
			if (child.node === this.node) {
				// Anonymous grid row or flex line: it has no box, so its items are
				// children of this container's clone.
				child.#buildChildren(el, childInputBT, cloneMap, number);
				continue;
			}
			const previous = el.lastElementChild;
			child.#buildInto(childInputBT, el, cloneMap, number);
			if (child.gridRowStart !== null) {
				// The item's box here is its clone or the wrapper standing in for it.
				const built = previous ? previous.nextElementSibling : el.firstElementChild;
				if (built) applyGridRows(built, child);
			}
		}
		this.#buildSpanningCells(null, el, cloneMap, parentNumber);
	}

	/**
	 * Hold the columns of the spanning cells that come just before one of the
	 * row's own cells, or after its last when `before` is null. The table or
	 * row group's fragment number is in their ids, because each of its
	 * continuations holds the columns again.
	 */
	#buildSpanningCells(before, rowEl, cloneMap, groupNumber) {
		for (const spanning of this.spanningCells) {
			if (spanning.before !== before) continue;
			const { node, rowSpan } = spanning;
			const el = cloneSource(node.element, false);
			el.setAttribute("rowspan", rowSpan);
			el.setAttribute("data-split-from", "");
			el.setAttribute("data-past-block-end", "");
			el.setAttribute("role", "generic");
			numberIds(el, groupNumber);
			if (node.hasOrthogonalFlow) el.setAttribute("data-orthogonal", "");
			cloneMap.track(el, node.element);
			rowEl.appendChild(el);
		}
	}

	/**
	 * Build the line boxes of an anonymous inline node straight into the
	 * containing block's clone. Uses inlineItemsData + break token offsets
	 * to reconstruct only the visible portion of the content.
	 */
	#buildInline(inputBreakToken, parentEl, cloneMap, blockNumber) {
		const data = this.node.inlineItemsData;
		const { startOffset, endOffset, pseudoContext } = this.#inlineRange(inputBreakToken);

		const isInlineToken = this.breakToken?.type === BREAK_TOKEN_INLINE;
		const hasTrailingCollapsibleSpace = isInlineToken
			? this.breakToken.hasTrailingCollapsibleSpace
			: false;
		const isHyphenated = isInlineToken ? this.breakToken.isHyphenated : false;
		const hyphenateCharacter = isInlineToken ? this.breakToken.hyphenateCharacter : DEFAULT_HYPHEN;

		const docFragment = document.createDocumentFragment();
		Fragment.buildInlineContent(data.items, data.textContent, startOffset, endOffset, docFragment, {
			pseudoContext,
			hasTrailingCollapsibleSpace,
			isHyphenated,
			hyphenateCharacter,
			cloneMap,
			blockNumber,
		});
		parentEl.appendChild(docFragment);
	}

	/**
	 * The part of an anonymous inline node's content this fragment shows.
	 */
	#inlineRange(inputBreakToken) {
		const isInline = (token) => token?.type === BREAK_TOKEN_INLINE;
		const isResumed =
			inputBreakToken &&
			!inputBreakToken.isBreakBefore &&
			(isInline(inputBreakToken)
				? inputBreakToken.textOffset > 0
				: inputBreakToken.consumedBlockSize > 0);
		return {
			startOffset: isInline(inputBreakToken) ? inputBreakToken.textOffset : 0,
			endOffset: isInline(this.breakToken)
				? this.breakToken.textOffset
				: this.node.inlineItemsData.textContent.length,
			pseudoContext: { isContinuation: !!isResumed, willContinue: !!this.breakToken },
		};
	}

	/**
	 * The source elements an anonymous inline node's fragment shows, in
	 * document order. An atomic inline stands for its whole subtree.
	 *
	 * @param {BreakToken|null} inputBreakToken - The token the fragment resumes from
	 * @returns {Generator<{ element: Element, isAtomic: boolean, isContinuation: boolean }>}
	 */
	*inlineElements(inputBreakToken) {
		const { items, textContent } = this.node.inlineItemsData;
		const { startOffset, endOffset, pseudoContext } = this.#inlineRange(inputBreakToken);
		for (const item of visibleInlineItems(items, textContent, startOffset, endOffset, pseudoContext)) {
			const isAtomic = item.type === INLINE_ATOMIC;
			if (!isAtomic && item.type !== INLINE_OPEN_TAG) continue;
			yield { element: item.element, isAtomic, isContinuation: item.startOffset < startOffset };
		}
	}

	#appendWithBlockSlice(el, parentEl, inputBreakToken) {
		const consumed = consumedBlockSize(inputBreakToken);
		if (this.isAbsolute) {
			// A wrapper would take space in the flow, and does not clip the box
			// unless it is its containing block.
			if (consumed > 0) setTypedAttribute(el, "data-slice-offset", consumed);
			setTypedAttribute(el, "data-clip-size", this.blockSize);
			parentEl.appendChild(el);
			return;
		}
		const wrapper = document.createElement("div");
		setTypedAttribute(wrapper, "data-block-slice", this.blockSize);
		if (consumed > 0) {
			setTypedAttribute(el, "data-slice-offset", consumed);
		}
		// Text wraps beside a slice as it does beside the whole float.
		if (this.isFloat) {
			const floatSide = this.node.styleMap.get("float")?.value;
			if (floatSide && floatSide !== "none") setTypedAttribute(wrapper, "data-slice-float", floatSide);
		}
		wrapper.appendChild(el);
		parentEl.appendChild(wrapper);
	}

	/**
	 * Size an independently composed fragment without changing its inline-axis
	 * box model. For content-box elements, translate the fragment's border-box
	 * block size back to the CSS block-size after accounting for the decorations
	 * that this fragment actually paints.
	 */
	#appendSizedFragment(el, parentEl, inputBreakToken) {
		const blockSize = this.#cssBlockSize(inputBreakToken) - this.collapsedMarginStart;
		setTypedAttribute(el, "data-block-size", Math.max(0, blockSize));
		parentEl.appendChild(el);
	}

	#applyHandlerSize(el, inputBreakToken) {
		if (this.cssInlineSize !== null) setTypedAttribute(el, "data-inline-size", this.cssInlineSize);
		// A slice is sized by its wrapper.
		if (this.isBlockSizeSet && !this.needsBlockClip) {
			setTypedAttribute(el, "data-block-size", this.#cssBlockSize(inputBreakToken));
		}
	}

	#cssBlockSize(inputBreakToken) {
		const node = this.node;
		const isClone = node.boxDecorationBreak === "clone";
		const isResumed = consumedBlockSize(inputBreakToken) > 0;
		const continuesOwnBox = !!this.breakToken?.continuesOwnBox;
		let insets = this.blockEndFill;
		if (isClone || !isResumed) {
			insets += node.paddingBlockStart + node.borderBlockStart;
		}
		if (isClone || !continuesOwnBox) {
			insets += node.paddingBlockEnd + node.borderBlockEnd;
		}
		const height = node.boxSizing === "border-box" ? this.blockSize : this.blockSize - insets;
		return Math.max(0, height);
	}

	/**
	 * Build a multicol container fragment.
	 * Clones the element, disables native columns, builds each column
	 * child as a flex item with the column's inline-size and gap.
	 */
	#buildMulticol(inputBreakToken, parentEl, cloneMap) {
		const node = this.node;
		const { columnGap, columnHeight, rowStarts } = this.multicolData;
		const columnBlockSize = columnHeight ?? this.blockSize;

		const el = cloneSource(node.element, false);
		cloneMap.track(el, node.element);
		this.#applySplitAttributes(el, inputBreakToken, cloneMap);
		if (this.truncateMarginBlockStart) el.setAttribute("data-truncate-margin", "");
		if (this.truncateMarginBlockEnd) el.setAttribute("data-truncate-margin-end", "");
		this.#applyListStart(el, inputBreakToken);
		// Columns are fragmentainers: they clip at the column height, not at
		// the multicol's used block-size, which a parallel flow (§2.1) adds
		// nothing to. The multicol keeps that used size.
		setTypedAttribute(el, "data-multicol-block-size", this.#cssBlockSize(inputBreakToken));
		if (inputBreakToken?.isAtBlockEnd) el.setAttribute("data-past-block-end", "");

		const hasRows = rowStarts.length > 1;
		if (hasRows) el.setAttribute("data-multicol-rows", "");

		for (let i = 0; i < this.childFragments.length; i++) {
			const colFragment = this.childFragments[i];

			if (i > 0 && rowStarts.includes(i)) {
				const rowEl = document.createElement("div");
				rowEl.setAttribute("data-column-row", "");
				el.appendChild(rowEl);
			} else if (i > 0 && columnGap > 0) {
				const gapEl = document.createElement("div");
				setTypedAttribute(gapEl, "data-column-gap", columnGap);
				el.appendChild(gapEl);
			}

			const colEl = document.createElement("div");
			setTypedAttribute(colEl, "data-column-inline-size", colFragment.inlineSize);
			setTypedAttribute(colEl, "data-column-block-size", hasRows ? colFragment.blockSize : columnBlockSize);

			// Thread break tokens: col 0 uses inputBreakToken, col N uses col N-1's breakToken
			const colInputBT =
				i === 0
					? (inputBreakToken?.childBreakTokens?.[0] ?? null)
					: this.childFragments[i - 1].breakToken;

			for (const child of colFragment.childFragments) {
				if (!child.node) continue;
				const childInputBT = findChildBreakToken(colInputBT, child.node);
				child.#buildInto(childInputBT, colEl, cloneMap, fragmentNumber(colInputBT));
			}

			el.appendChild(colEl);
		}

		parentEl.appendChild(el);
	}

	/**
	 * Mark cloned elements with data-split-from / data-split-to attributes
	 * so the override stylesheet can suppress first/last-fragment-only CSS.
	 *
	 * @param {Element} el - The cloned element
	 * @param {BreakToken|null} inputBreakToken - non-null if continuation
	 * @param {CloneMap} cloneMap
	 */
	#applySplitAttributes(el, inputBreakToken, cloneMap) {
		const isResumed = isContinuation(inputBreakToken);
		this.#recordSplit(el, inputBreakToken, cloneMap);
		if (isResumed) el.setAttribute("data-split-from", splitValue(inputBreakToken));
		if (this.isAbsolute && inputBreakToken && !inputBreakToken.isBreakBefore) {
			el.setAttribute("data-auto-inset", "");
		}
		if (this.breakToken) {
			// A box at its block-end is complete, decorations included; only
			// its overflow continues (§2.1).
			if (this.breakToken.continuesOwnBox) el.setAttribute("data-split-to", "");
			if (this.blockEndFill > 0) {
				const { boxDecorationBreak, paddingBlockEnd } = this.node;
				const padding = boxDecorationBreak === "clone" ? paddingBlockEnd : 0;
				setTypedAttribute(el, "data-block-end-fill", padding + this.blockEndFill);
			}
			this.#applyTextAlignLast(el);
		}
		if (this.node.boxDecorationBreak === "clone" && (isResumed || this.breakToken)) {
			el.setAttribute("data-box-decoration-clone", "");
		}
	}

	/**
	 * Keep a split box's clone to be joined to its other fragments once the
	 * page is built.
	 *
	 * @param {Element} el - The cloned element
	 * @param {BreakToken|null} inputBreakToken - non-null if continuation
	 * @param {CloneMap} cloneMap
	 */
	#recordSplit(el, inputBreakToken, cloneMap) {
		const number = fragmentNumber(inputBreakToken);
		const next = this.breakToken ? nextFragmentNumber(this.breakToken) : null;
		if (number > 1 || next) cloneMap.splits.push({ el, source: this.node.element, number, next });
	}

	#markRepeated(el, parentNumber) {
		el.setAttribute("data-repeated", "");
		hideRepeated(el, parentNumber);
	}

	/**
	 * A table resumes at its next row, without the border-spacing above it. The
	 * browser draws that spacing in every table, so the clone is pulled up by it.
	 */
	#hideTableEdgeSpacing(el) {
		const { borderSpacingBlock, boxDecorationBreak } = this.node;
		// A caption stays above the spacing, and a cloned border would leave the page.
		const hasCaption = this.childFragments.some((child) => child.node.display === "table-caption");
		if (borderSpacingBlock === 0 || boxDecorationBreak === "clone" || hasCaption) return;
		setTypedAttribute(el, "data-slice-offset", borderSpacingBlock);
	}

	#isDeepestSplitElement() {
		// The anonymous inline node's break belongs to this element: it is the
		// box the lines are in.
		const childBreakTokens = this.breakToken?.childBreakTokens ?? [];
		if (this.breakToken?.isAtBlockEnd || this.breakToken?.isDeferred) {
			return childBreakTokens.some((token) => token.node?.isInlineNode);
		}
		return !childBreakTokens.some((token) => token.continuesInFlow && !token.node?.isInlineNode);
	}

	#applyTextAlignLast(el) {
		if (!this.#isDeepestSplitElement()) return;

		const alignLast = this.#resolvedTextAlignLastForSplit();
		if (!alignLast) return;

		setTypedAttribute(el, "data-align-last", alignLast);
	}

	#resolvedTextAlignLastForSplit() {
		const alignLast = this.node.textAlignLast;
		if (alignLast === "auto") {
			return this.node.textAlign === "justify" ? "justify" : null;
		}
		return alignLast;
	}

	/**
	 * Set the start attribute of an <ol>, so that its items keep the numbers
	 * they have in the whole list.
	 */
	#applyListStart(el, inputBreakToken) {
		if (el.tagName !== "OL" || (!inputBreakToken && !(el.reversed && this.breakToken))) return;
		const items = [...shownListItems(this, inputBreakToken)];
		if (items.length > 0) el.setAttribute("start", listStart(this.node, items));
	}

	/**
	 * Build DOM content from inline items within the given text offset range.
	 * Reconstructs text nodes, inline elements, `<br>` elements, and atomic inlines
	 * for only the visible portion of the content.
	 *
	 * @param {Object[]} items - InlineItemsData.items array
	 * @param {string} textContent - concatenated text string
	 * @param {number} startOffset - visible range start (from input break token)
	 * @param {number} endOffset - visible range end (from output break token)
	 * @param {Element|DocumentFragment} container - Target for the reconstructed nodes
	 * @param {Object} [options]
	 * @param {{isContinuation: boolean, willContinue: boolean}|null} [options.pseudoContext=null] -
	 *   Suppress the containing block's `::before` on continuations and its
	 *   `::after` when another fragment follows.
	 * @param {boolean} [options.hasTrailingCollapsibleSpace=false] - trim one
	 *   trailing space from the last rendered text node
	 * @param {boolean} [options.isHyphenated=false] - append a hyphen glyph
	 *   after the last rendered text node (stripping a trailing soft hyphen first)
	 * @param {string} [options.hyphenateCharacter=DEFAULT_HYPHEN] - Glyph appended
	 *   when `isHyphenated` is true. Defaults to U+2010 HYPHEN.
	 * @param {CloneMap|null} [options.cloneMap=null] - Receives the clones of
	 *   materialized pseudo elements
	 * @param {number} [options.blockNumber=1] - One-based fragment number of the containing block
	 */
	static buildInlineContent(
		items,
		textContent,
		startOffset,
		endOffset,
		container,
		{
			pseudoContext = null,
			hasTrailingCollapsibleSpace = false,
			isHyphenated = false,
			hyphenateCharacter = DEFAULT_HYPHEN,
			cloneMap = null,
			blockNumber = 1,
		} = {},
	) {
		let current = container;
		const stack = [];
		let lastTextNode = null;

		for (const item of visibleInlineItems(items, textContent, startOffset, endOffset, pseudoContext)) {
			if (item.type === INLINE_TEXT) {
				const visStart = Math.max(item.startOffset, startOffset);
				const visEnd = Math.min(item.endOffset, endOffset);
				const text = textContent.slice(visStart, visEnd);

				if (text.length > 0) {
					lastTextNode = document.createTextNode(text);
					current.appendChild(lastTextNode);
				}
			} else if (item.type === INLINE_OPEN_TAG) {
				const el = cloneSource(item.element, false);
				if (item.startOffset < startOffset) {
					numberIds(el, blockNumber);
					el.setAttribute("data-inline-split-from", "");
				}
				if (item.endOffset > endOffset) el.setAttribute("data-inline-split-to", "");
				if (isPseudoElement(el)) cloneMap?.track(el, item.element);
				current.appendChild(el);
				stack.push(current);
				current = el;
			} else if (item.type === INLINE_CLOSE_TAG) {
				current = stack.pop() || container;
			} else if (item.type === INLINE_CONTROL) {
				current.appendChild(document.createElement("br"));
			} else if (item.type === INLINE_ATOMIC) {
				const el = cloneSource(item.element, true);
				if (cloneMap) trackPseudos(el, item.element, cloneMap);
				current.appendChild(el);
			}
		}

		if (lastTextNode && hasTrailingCollapsibleSpace) {
			const t = lastTextNode.textContent;
			if (t.length > 0 && t.charCodeAt(t.length - 1) === 0x20) {
				lastTextNode.textContent = t.slice(0, -1);
			}
		}

		if (lastTextNode && isHyphenated) {
			let t = lastTextNode.textContent;
			if (t.length > 0 && t.charCodeAt(t.length - 1) === 0x00ad) {
				t = t.slice(0, -1);
			}
			lastTextNode.textContent = t + hyphenateCharacter;
		}
	}
}

/**
 * The inline items a text offset range shows, in document order. Every open
 * tag yielded is matched by its close tag.
 *
 * @param {Object[]} items - InlineItemsData.items array
 * @param {string} textContent - Concatenated text string
 * @param {number} startOffset
 * @param {number} endOffset
 * @param {{isContinuation: boolean, willContinue: boolean}|null} pseudoContext -
 *   See `Fragment.buildInlineContent`
 * @returns {Generator<Object>}
 */
function* visibleInlineItems(items, textContent, startOffset, endOffset, pseudoContext) {
	let depth = 0;
	// The containing block's own pseudos are top-level items. A nested
	// inline's sit at the ends of its range, so their offsets already place
	// them in the fragment that starts or ends that inline.
	const isSuppressed = (element) => {
		if (pseudoContext === null || depth > 0 || !isPseudoElement(element)) return false;
		const which = element.dataset.pseudo;
		return (
			(which === "before" && pseudoContext.isContinuation) ||
			(which === "after" && pseudoContext.willContinue)
		);
	};
	const continues = endOffset < textContent.length;

	for (let i = 0; i < items.length; i++) {
		const item = items[i];
		if (item.type === INLINE_TEXT) {
			if (item.endOffset <= startOffset) continue;
			if (item.startOffset >= endOffset) return;
			yield item;
		} else if (item.type === INLINE_OPEN_TAG) {
			// An empty inline occupies no offset of its own: it belongs to the
			// one fragment whose lines render it, the side of a break that
			// `SourceOrder.boundary()` puts it on. An inline whose content
			// ended before this fragment still opens here, as a shell, around
			// an empty inline that starts this fragment's first line.
			let outside;
			if (item.startOffset === item.endOffset) {
				outside = !emptyInlineIsWithin(items, textContent, i, startOffset, endOffset, continues);
			} else if (item.startOffset >= endOffset) {
				outside = true;
			} else if (item.endOffset > startOffset) {
				outside = false;
			} else {
				outside = !closesAroundEmptyInlineWithin(
					items,
					textContent,
					i,
					startOffset,
					endOffset,
					continues,
				);
			}
			if (outside || isSuppressed(item.element)) {
				let open = 1;
				while (open > 0 && ++i < items.length) {
					if (items[i].type === INLINE_OPEN_TAG) open++;
					else if (items[i].type === INLINE_CLOSE_TAG) open--;
				}
				continue;
			}
			depth++;
			yield item;
		} else if (item.type === INLINE_CLOSE_TAG) {
			depth--;
			yield item;
		} else if (item.startOffset >= startOffset && item.startOffset < endOffset) {
			if (item.type !== INLINE_ATOMIC || !isSuppressed(item.element)) yield item;
		}
	}
}

/** Pair the materialized pseudos of a deep clone with their sources. */
function trackPseudos(clone, source, cloneMap) {
	const sources = source.querySelectorAll("frag-pseudo");
	const clones = clone.querySelectorAll("frag-pseudo");
	for (let i = 0; i < clones.length; i++) cloneMap.track(clones[i], sources[i]);
	if (isPseudoElement(source)) cloneMap.track(clone, source);
}

/**
 * Write the text layout resolved for materialized pseudos into their clones.
 * Chromium leaves the text of a native pseudo out of a tagged PDF.
 *
 * @param {Element|DocumentFragment} content - Composed content
 * @param {Map<Element, string>|null} texts - Text by source pseudo element
 * @param {CloneMap} cloneMap
 * @returns {void}
 */
export function writePseudoTexts(content, texts, cloneMap) {
	if (!texts?.size) return;
	for (const clone of content.querySelectorAll("frag-pseudo")) {
		const text = texts.get(cloneMap.get(clone));
		if (text === undefined || clone.textContent === text) continue;
		clone.textContent = text;
		clone.setAttribute("data-frag-text", "");
	}
}

/**
 * Stamp a grid item's renumbered row lines for the override sheet, which
 * places the item from them.
 *
 * @param {Element} el - The item clone, or the wrapper standing in for it
 * @param {Fragment} item - The grid item's fragment
 */
function applyGridRows(el, item) {
	setTypedAttribute(el, "data-grid-row-start", String(item.gridRowStart));
	if (item.gridRowEnd !== null) setTypedAttribute(el, "data-grid-row-end", String(item.gridRowEnd));
}

/**
 * Add columns with the widths of the whole table, which the override sheet
 * lays this fragment of it out with.
 *
 * @param {Element} table
 * @param {{ inlineSize: number, columnWidths: Array<number|null> }} tableData
 */
function appendTableColumns(table, { inlineSize, columnWidths }) {
	setTypedAttribute(table, "data-table-inline-size", inlineSize);
	const group = document.createElement("colgroup");
	for (const width of columnWidths) {
		const column = document.createElement("col");
		if (width !== null) setTypedAttribute(column, "data-table-column", width);
		group.appendChild(column);
	}
	table.appendChild(group);
}

/**
 * Whether handlers changed the content of a box, at any depth, so that the
 * browser's measurement of the source box no longer describes its fragment.
 *
 * @param {Pick<Fragment, "removedChildren"|"childFragments">} box
 * @returns {boolean}
 */
export function hasHandlerLayout({ removedChildren, childFragments }) {
	return removedChildren.length > 0 ||
		childFragments.some((child) =>
			child.isBlockSizeSet || child.cssInlineSize !== null || hasHandlerLayout(child),
		);
}

function consumedBlockSize(inputBreakToken) {
	return inputBreakToken?.type === BREAK_TOKEN_BLOCK ? inputBreakToken.consumedBlockSize : 0;
}

// A token's sequence number is the zero-based index of the fragment it ends,
// and fragment numbers count from one.
function nextFragmentNumber(breakToken) {
	return breakToken.sequenceNumber + 2;
}

/**
 * The one-based number, among its box's fragments, of the one that resumes
 * from `inputBreakToken`.
 *
 * @param {BreakToken|null} inputBreakToken
 * @returns {number}
 */
function fragmentNumber(inputBreakToken) {
	return isContinuation(inputBreakToken) ? nextFragmentNumber(inputBreakToken) : 1;
}

/**
 * Whether a materialized pseudo element belongs in the fragment being built.
 * ::before is excluded on continuation fragments; ::after is excluded on
 * fragments whose box continues.
 *
 * @param {Element} element - the <frag-pseudo> element
 * @param {BreakToken|null} inputBreakToken - the containing
 *   fragment's input break token
 * @param {BreakToken|null} outputBreakToken - the containing
 *   fragment's own break token
 * @returns {boolean} true if the pseudo should be included
 */
function shouldBuildPseudo(element, inputBreakToken, outputBreakToken) {
	if (!isPseudoElement(element)) return true;
	const which = element.dataset.pseudo;
	if (which === "before" && inputBreakToken && !inputBreakToken.isBreakBefore) return false;
	if (which === "after" && outputBreakToken) return false;
	return true;
}

/**
 * Whether composing this fragment would put nothing in the output.
 *
 * A box whose content was all pushed to the next fragmentainer composes as an
 * empty shell — an `<ol>` whose only `<li>` had no visible text, say — and is
 * dropped so the box's block-start decorations are painted on the slice that
 * shows content instead. The decision is a pure function of the fragment and
 * the token it resumed from, so composition can skip a shell without observing
 * what it just built and without touching layout output. Mirrors the branches
 * of `Fragment#buildInto`.
 *
 * @param {Fragment} fragment
 * @param {BreakToken|null} inputBreakToken - the token this
 *   fragment resumes from, i.e. the previous fragmentainer's token for this box
 * @returns {boolean}
 */
export function rendersNothing(fragment, inputBreakToken) {
	if (!fragment.node) return true;
	const node = fragment.node;

	// Past its block-end the box still composes, emptied, to hold its track
	// open (§2.1) — unless it has no element to clone.
	if (inputBreakToken?.type === BREAK_TOKEN_BLOCK && inputBreakToken.isAtBlockEnd) {
		return !node.element;
	}

	if (node.isInlineNode) {
		const data = node.inlineItemsData;
		if (!data?.items?.length) return true;
		const startOffset =
			inputBreakToken?.type === BREAK_TOKEN_INLINE ? inputBreakToken.textOffset : 0;
		const endOffset =
			fragment.breakToken?.type === BREAK_TOKEN_INLINE
				? fragment.breakToken.textOffset
				: data.textContent.length;
		// No visible text and content continuing on the next fragmentainer: an
		// <li> showing only its ::marker, say.
		return startOffset >= endOffset && !!fragment.breakToken;
	}

	// The block-start inset of a box can fill a fragmentainer on its own.
	if (node.element && fragment.blockSize > 0) return false;

	if (fragment.hasBlockChildren) {
		if (!fragment.breakToken?.continuesOwnBox || fragment.needsBlockClip) return false;
		const taken = new Set();
		for (const child of fragment.childFragments) {
			if (!child.node) continue;
			if (
				child.node.element &&
				!shouldBuildPseudo(child.node.element, inputBreakToken, fragment.breakToken)
			) {
				continue;
			}
			const childInputBT = findChildBreakToken(inputBreakToken, child.node, taken);
			if (!rendersNothing(child, childInputBT)) return false;
		}
		return true;
	}

	// A block-clip slice is not a shell: it renders the visible slice of a box
	// whose content was all placed.
	return (
		fragment.childFragments.length === 0 &&
		!!fragment.breakToken?.continuesOwnBox &&
		node.children?.length > 0 &&
		!fragment.needsBlockClip
	);
}

/**
 * The items of a list that one of its fragments shows, in the order of their
 * clones.
 *
 * @param {Fragment} fragment - A fragment of the list, or of a box in it
 * @param {BreakToken|null} inputBreakToken
 * @returns {Generator<import("./list-numbers.js").ListItem>}
 */
function* shownListItems(fragment, inputBreakToken) {
	const taken = new Set();
	for (const child of fragment.childFragments) {
		const { node } = child;
		if (!node) continue;
		const token = findChildBreakToken(inputBreakToken, node, taken);
		if (rendersNothing(child, token)) continue;
		if (isListItem(node)) yield { node, isResumed: isContinuation(token) };
		else if (isMonolithic(node)) yield* listItems([node]);
		// A grid row or a flex line has the node of its container.
		else if (!isList(node) || node === fragment.node) yield* shownListItems(child, token);
	}
}

/**
 * Clone an element along with what is drawn on its canvases. HTML §4.12.5:
 * cloning a canvas copies its attributes and not its bitmap.
 *
 * @param {Element} element
 * @param {boolean} isDeep
 * @returns {Element}
 */
export function cloneWithCanvases(element, isDeep) {
	const clone = element.cloneNode(isDeep);
	if (!isDeep && clone.localName !== "canvas") return clone;
	const findCanvases = (root) => (root.localName === "canvas" ? [root] : root.querySelectorAll("canvas"));
	const canvases = findCanvases(clone);
	if (canvases.length === 0) return clone;
	const sources = findCanvases(element);
	canvases.forEach((canvas, i) => {
		// drawImage throws for a source with no width or height.
		if (canvas.width && canvas.height) canvas.getContext("2d").drawImage(sources[i], 0, 0);
	});
	return clone;
}

/** Clone a source element without measurement attributes or counter markers. */
function cloneSource(element, isDeep) {
	const clone = cloneWithCanvases(element, isDeep);
	removeTypedAttribute(clone, "data-measure-margin");
	clone.removeAttribute("data-resumed");
	if (isDeep) {
		for (const el of clone.querySelectorAll("[data-measure-margin], [data-resumed]")) {
			removeTypedAttribute(el, "data-measure-margin");
			el.removeAttribute("data-resumed");
		}
		for (const marker of clone.querySelectorAll("[data-counter-marker]")) marker.remove();
	}
	return clone;
}
