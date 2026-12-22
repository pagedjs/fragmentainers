/**
 * @param {CSSStyleDeclaration} style
 * @returns {{ name: string, value: string, priority: string }[]} The longhands `style` declares.
 */
function readDeclarations(style) {
	return Array.from(style, (name) => ({
		name,
		value: style.getPropertyValue(name),
		priority: style.getPropertyPriority(name),
	}));
}

/** Put back the inline style one `setStyle()` call replaced. */
function restoreStyle(entry) {
	const { element, property, hadStyleAttr } = entry;
	const { style } = element;
	if (style.cssText === entry.writtenText) {
		style.cssText = entry.prevText;
	} else if (
		style.getPropertyValue(property) !== entry.writtenValue ||
		style.getPropertyPriority(property) !== entry.writtenPriority
	) {
		return;
	} else if (entry.prevValue !== "") {
		style.setProperty(property, entry.prevValue, entry.prevPriority);
	} else {
		const declared = new Set(style);
		style.removeProperty(property);
		for (const { name, value, priority } of entry.prevLonghands) {
			// Only the longhands that went with the property are missing now.
			if (declared.has(name) && style.getPropertyValue(name) === "") {
				style.setProperty(name, value, priority);
			}
		}
	}
	if (!hadStyleAttr && element.getAttribute("style") === "") {
		element.removeAttribute("style");
	}
}

/**
 * Records reversible source DOM mutations made by one handler and unwinds them
 * in LIFO order when the flow rebuilds or destroys. Author edits made after a
 * stamp stand: properties and attributes whose live value no longer matches
 * what was written are skipped on restore, and replaced/inserted nodes are
 * restored only while still inside `content`.
 */
export class SourceStamps {
	/** @type {Array<object>} */
	#entries = [];

	/**
	 * Set an inline style property and record the prior value for restoration.
	 *
	 * @param {HTMLElement|SVGElement} element
	 * @param {string} property - CSS property name (including custom properties).
	 * @param {string} value - Property value to apply.
	 * @param {string} [priority] - Optional CSS priority (e.g. `"important"`).
	 * @returns {boolean} True when the element's inline style changed.
	 */
	setStyle(element, property, value, priority = "") {
		const hadStyleAttr = element.hasAttribute("style");
		const prevText = element.style.cssText;
		const prevValue = element.style.getPropertyValue(property);
		const prevPriority = element.style.getPropertyPriority(property);
		if (prevValue === value && prevPriority === priority) {
			return false;
		}
		// A shorthand reads as empty when only some of its longhands are set.
		const prevLonghands = prevValue === "" ? readDeclarations(element.style) : [];
		element.style.setProperty(property, value, priority);
		const writtenValue = element.style.getPropertyValue(property);
		const writtenPriority = element.style.getPropertyPriority(property);
		this.#entries.push({
			kind: "style",
			element,
			property,
			hadStyleAttr,
			prevText,
			prevValue,
			prevPriority,
			prevLonghands,
			writtenText: element.style.cssText,
			writtenValue,
			writtenPriority,
		});
		return true;
	}

	/**
	 * Set an element attribute and record the prior value for restoration.
	 *
	 * @param {Element} element
	 * @param {string} name - Attribute name.
	 * @param {string} value - Attribute value to set.
	 * @returns {void}
	 */
	setAttribute(element, name, value) {
		const prevValue = element.getAttribute(name);
		const writtenValue = String(value);
		if (prevValue === writtenValue) return;
		element.setAttribute(name, writtenValue);
		this.#entries.push({
			kind: "attribute",
			element,
			name,
			prevValue,
			writtenValue,
		});
	}

	/**
	 * Replace `original` with `replacement` in the DOM and record the swap so
	 * `original` is restored where `replacement` stands.
	 *
	 * @param {Node} original
	 * @param {Node} replacement
	 * @returns {void}
	 */
	replaceNode(original, replacement) {
		original.replaceWith(replacement);
		this.#entries.push({
			kind: "replace",
			original,
			replacement,
		});
	}

	/**
	 * Track a node inserted into the source so restore removes it if it is
	 * still inside `content`.
	 *
	 * @param {Node} node
	 * @returns {void}
	 */
	trackInserted(node) {
		this.#entries.push({
			kind: "insert",
			node,
		});
	}

	/**
	 * Unwind all recorded mutations in reverse (LIFO) order and clear the log.
	 *
	 * @param {DocumentFragment|Element} content
	 * @returns {void}
	 */
	restore(content) {
		for (let i = this.#entries.length - 1; i >= 0; i--) {
			const entry = this.#entries[i];
			if (entry.kind === "style") {
				if (content.contains(entry.element)) restoreStyle(entry);
			} else if (entry.kind === "attribute") {
				const { element, name, prevValue, writtenValue } = entry;
				if (!content.contains(element)) continue;
				if (element.getAttribute(name) !== writtenValue) continue;
				if (prevValue === null) {
					element.removeAttribute(name);
				} else {
					element.setAttribute(name, prevValue);
				}
			} else if (entry.kind === "replace") {
				const { original, replacement } = entry;
				if (content.contains(replacement)) {
					replacement.replaceWith(original);
				}
			} else if (entry.kind === "insert") {
				const { node } = entry;
				if (content.contains(node) && node.parentNode) {
					node.parentNode.removeChild(node);
				}
			}
		}
		this.#entries.length = 0;
	}
}
