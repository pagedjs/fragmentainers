/**
 * Clone an element along with what `cloneNode` leaves out: the bitmap of a
 * canvas (HTML §4.12.5) and an open shadow root that is not clonable
 * (DOM §4.4).
 *
 * @param {Element} element
 * @param {boolean} isDeep
 * @returns {Element}
 */
export function cloneElement(element, isDeep) {
	const clone = element.cloneNode(isDeep);
	const descendants = isDeep ? element.querySelectorAll?.("*") ?? [] : [];
	const copies = descendants.length > 0 ? clone.querySelectorAll("*") : [];
	completeClone(element, clone);
	descendants.forEach((source, i) => completeClone(source, copies[i]));
	return clone;
}

function completeClone(source, copy) {
	const { localName, shadowRoot } = source;
	// drawImage throws for a source with no width or height.
	if (localName === "canvas" && copy.width && copy.height) copy.getContext("2d").drawImage(source, 0, 0);
	// A custom element attaches its own shadow root, which throws if it has one.
	if (!shadowRoot || copy.shadowRoot || customElements.get(localName)) return;
	const root = copy.attachShadow({ mode: "open" });
	root.adoptedStyleSheets = shadowRoot.adoptedStyleSheets;
	for (const child of shadowRoot.childNodes) root.append(cloneElement(child, true));
}
