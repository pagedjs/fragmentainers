import { hasShadowBoxes, isReplacedElement } from "../layout/layout-helpers.js";

// Inline item types (InlineItemsData.items[].type)
export const INLINE_TEXT = "Text";
export const INLINE_CONTROL = "Control";
export const INLINE_OPEN_TAG = "OpenTag";
export const INLINE_CLOSE_TAG = "CloseTag";
export const INLINE_ATOMIC = "AtomicInline";

/**
 * Whether an element's `::before` or `::after` generates a box.
 *
 * @param {Element} element
 * @param {"before"|"after"} pseudo
 * @returns {boolean}
 */
export function hasPseudoContent(element, pseudo) {
	const { content } = getComputedStyle(element, `::${pseudo}`);
	return Boolean(content) && content !== "none" && content !== "normal";
}

/**
 * Walk DOM inline content and build a flat InlineItemsData structure.
 *
 * Collects text nodes, inline elements, and <br> elements into
 * the format expected by InlineContentAlgorithm.
 *
 * @param {Node[]|NodeList} nodes
 * @returns {{ items: Object[], textContent: string }}
 */
export function collectInlineItems(nodes) {
	const items = [];
	const textParts = [];
	let offset = 0;

	// Sibling text nodes share a parent, so cache computed styles for the
	// duration of this walk rather than re-reading getComputedStyle per node.
	const styleCache = new Map();
	const styleOf = (el) => {
		let style = styleCache.get(el);
		if (!style) {
			style = getComputedStyle(el);
			styleCache.set(el, style);
		}
		return style;
	};

	function walk(node) {
		if (node.nodeType === Node.TEXT_NODE) {
			const content = node.textContent;
			if (content.length > 0) {
				const parentStyle = styleOf(node.parentElement);
				items.push({
					type: INLINE_TEXT,
					startOffset: offset,
					endOffset: offset + content.length,
					domNode: node,
					whiteSpace: parentStyle.whiteSpace,
					hyphens: parentStyle.hyphens || "manual",
					hyphenateCharacter: parentStyle.hyphenateCharacter || "auto",
				});
				textParts.push(content);
				offset += content.length;
			}
			return;
		}

		if (node.nodeType !== Node.ELEMENT_NODE) return;

		const el = /** @type {Element} */ (node);
		const tagName = el.tagName.toLowerCase();

		if (tagName === "br") {
			items.push({
				type: INLINE_CONTROL,
				startOffset: offset,
				endOffset: offset + 1,
				domNode: el,
			});
			textParts.push("\n");
			offset += 1;
			return;
		}

		const display = styleOf(el).display;
		if (display === "none") return;

		const isInline = display === "inline" || display === "ruby";
		const isAtomicInline =
			display === "inline-block" || display === "inline-table" ||
			isReplacedElement(el) || hasShadowBoxes(el);

		// Native generated content: an empty inline still occupies a position
		// in the text stream, so a split cannot copy it onto both pages.
		const hasGeneratedContent = !isAtomicInline && el.childNodes.length === 0 &&
			["before", "after"].some((pseudo) => hasPseudoContent(el, pseudo));
		if (isAtomicInline || hasGeneratedContent) {
			items.push({
				type: INLINE_ATOMIC,
				startOffset: offset,
				endOffset: offset + 1,
				element: el,
			});
			textParts.push("\uFFFC");
			offset += 1;
			return;
		}

		if (isInline) {
			const openItem = {
				type: INLINE_OPEN_TAG,
				element: el,
				startOffset: offset,
			};
			items.push(openItem);
			for (const child of el.childNodes) {
				walk(child);
			}
			openItem.endOffset = offset;
			items.push({ type: INLINE_CLOSE_TAG, element: el });
			return;
		}

		items.push({
			type: INLINE_ATOMIC,
			startOffset: offset,
			endOffset: offset + 1,
			element: el,
			isAnnotation: display === "ruby-text",
		});
		textParts.push("\uFFFC");
		offset += 1;
	}

	for (const node of nodes) {
		walk(node);
	}

	return { items, textContent: textParts.join("") };
}
