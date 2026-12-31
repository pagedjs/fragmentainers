import { HORIZONTAL_AXES } from "../layout/flow-axes.js";
import { DEFAULT_OVERFLOW_THRESHOLD } from "../layout/layout-helpers.js";
import { isContinuation } from "./tokens.js";
import { resolveComposedCounters } from "./counter-state.js";
import { Fragmentainer } from "./fragmentainer.js";
import { sourceNodes, sourceSignature } from "./compositor.js";

/** @import { Fragment } from "./fragment.js" */
/** @import { Measurer } from "../measurement/measurer.js" */
/** @import { FragmentTree } from "./compositor.js" */

/**
 * Resolve the fields and handler placements of one fragmentainer, without its
 * content.
 *
 * @param {Fragment} fragment - The fragmentainer's root fragment
 * @param {Fragment|null} previous - Root fragment of the fragmentainer before it
 * @param {number} index - Absolute fragmentainer index
 * @param {object[]} [handlers] - Handlers in registration order
 * @returns {Fragmentainer}
 */
export function resolveFragmentainer(fragment, previous, index, handlers = []) {
	const fragmentainer = new Fragmentainer();
	fragmentainer.index = index;
	fragmentainer.constraints = fragment.constraints;
	fragmentainer.page = fragment.page;
	fragmentainer.pages = fragment.pages;
	fragmentainer.isFirst = fragment.isFirst;
	fragmentainer.isLast = fragment.isLast;
	fragmentainer.isBlank = fragment.isBlank;
	fragmentainer.blockSize = fragment.blockSize;
	fragmentainer.bodyMarginOffset = fragment.bodyMarginOffset;
	fragmentainer.reservedBlockStart = fragment.reservedBlockStart;
	fragmentainer.blockFlow = flowAxesOf(fragment).blockFlow;
	const token = previous?.breakToken ?? null;
	if (fragment.node?.boxDecorationBreak !== "clone") {
		// The body has ended in fragmentainers that only drain a parallel flow.
		const pastBody = !!previous && !previous.isBlank && !token;
		fragmentainer.sliceStart = pastBody || isContinuation(token);
		fragmentainer.sliceEnd = pastBody || !!fragment.breakToken?.continuesOwnBox;
	}
	if (fragmentainer.isBlank) {
		fragmentainer.beforeBody = fragment.breakToken === null;
	} else {
		fragmentainer.overflowThreshold = findLastIFCLineHeight(fragment) || DEFAULT_OVERFLOW_THRESHOLD;
	}
	for (const [slot, handler] of handlers.entries()) {
		const { data, placed } = fragment.handlerPlacements?.get(handler) ?? {};
		const result = handler.resolveFragmentainerData({ fragment, previous, fragmentainer, data, placed });
		if (result || data !== undefined || placed) {
			const resolved = result
				? {
					data: "data" in result ? result.data : data,
					placed: "placed" in result ? result.placed : placed,
				}
				: { data, placed };
			fragmentainer.setPlacement(slot, resolved);
		}
	}
	return fragmentainer;
}

/**
 * Resolve the content of a fragmentainer that is composed or serialized, while
 * its break tokens, counter state and measured layout nodes are available.
 *
 * @param {Fragmentainer} fragmentainer - Receives the content
 * @param {Fragment} fragment - The fragmentainer's root fragment
 * @param {Fragment|null} previous - Root fragment of the fragmentainer before it
 * @param {object[]} [handlers] - Handlers in registration order
 * @returns {void}
 */
export function resolveContent(fragmentainer, fragment, previous, handlers = []) {
	if (fragmentainer.isBlank) return;
	fragmentainer.content = fragment.forComposition(previous?.breakToken ?? null);
	resolveComposedCounters(fragmentainer.content, fragment, previous?.counterState);
	fragmentainer.fixedBoxes = fragment.fixedBoxes;
	if (fragment.flowFragments) {
		const flows = handlers.map((handler) => handler.getFlow());
		fragmentainer.flowFragments = fragment.flowFragments.map(({ flow, fragment: child, breakToken }) => {
			const slot = flows.indexOf(flow);
			if (slot < 0) throw new Error("Parallel flow has no registered handler");
			return { slot, fragment: child.forComposition(breakToken) };
		});
	}
}

/**
 * The flow axes of the root fragment's flow, or the horizontal-tb axes when
 * its node has no flow context.
 *
 * @param {Fragment} fragment
 * @returns {import("../layout/flow-axes.js").FlowAxes}
 */
function flowAxesOf(fragment) {
	const node = fragment.node;
	return node?.hasContext ? node.context.axes : HORIZONTAL_AXES;
}

/**
 * Walk the fragment tree bottom-up to find the last (deepest) IFC's
 * cached lineHeight. IFC nodes have lineHeight cached during layout,
 * so this works correctly even after the measurer is released and
 * elements are detached from the DOM.
 */
function findLastIFCLineHeight(fragment) {
	const children = fragment.childFragments;
	for (let i = children.length - 1; i >= 0; i--) {
		const child = children[i];
		if (!child.node) continue;
		if (child.node.isInlineNode) {
			return child.node.lineHeight;
		}
		const result = findLastIFCLineHeight(child);
		if (result) return result;
	}
	return null;
}

/**
 * Serialize the resolved fragmentainers of a settled flow for a Compositor. The
 * prepared source and a separate copy of the input get the same indices:
 * materialized pseudos disappear on teardown, so their nodes follow all
 * authored nodes, and the elements that layout made follow those.
 *
 * @param {(DocumentFragment|Element)[]} roots - Main source followed by any separate flows
 * @param {Iterable<Fragmentainer>} fragmentainers - Resolved in order as they are read
 * @param {object[]} handlers - Handlers in registration order
 * @param {Measurer} measurer
 * @param {{ liveProperties: ReadonlyMap<string, string>|null, getCssText: () => string }} shared
 * @returns {FragmentTree}
 */
export function serializeFragmentTree(roots, fragmentainers, handlers, measurer, { liveProperties, getCssText }) {
	const nodes = sourceNodes(roots.flatMap((root) => measurer.isGenerated(root) ? [...root.childNodes] : [root]));
	const ids = new Map();
	nodes.forEach((node, i) => ids.set(node, i));
	if (ids.size !== nodes.length) throw new Error("Composition sources overlap");
	const addElement = (element) => {
		ids.set(element, ids.size);
		if (element.textContent !== "" && element.firstChild?.nodeType === Node.TEXT_NODE) {
			ids.set(element.firstChild, ids.size);
		}
	};
	const generated = [];
	const id = (node) => {
		if (!ids.has(node)) {
			if (!measurer.isGenerated(node)) throw new Error("Fragment source is outside the indexed content");
			addElement(node);
			generated.push({ tag: node.localName, attributes: attributesOf(node), text: node.textContent });
		}
		return ids.get(node);
	};
	const prepared = measurer.getPreparedContent(roots);
	for (const { element } of prepared.pseudos) addElement(element);
	const pseudos = prepared.pseudos.map(({ element, host, resolved }) => (
		{ host: id(host), attributes: attributesOf(element), text: element.textContent, resolved }
	));
	const refs = Array.from(prepared.refs, ([element, ref]) => [id(element), ref]);
	const slots = handlers.map((handler) => handler.constructor.transferId ?? null);
	const idsInUse = new Set();
	for (const key of slots) {
		if (key === null) continue;
		if (typeof key !== "string" || !key || idsInUse.has(key)) {
			throw new Error("Handler transfer IDs must be unique non-empty strings");
		}
		idsInUse.add(key);
	}
	return {
		sourceSignature: sourceSignature(nodes),
		handlers: slots,
		pseudos,
		generated,
		refs,
		fragmentainers: Array.from(fragmentainers, (fragmentainer) => fragmentainer.toRecord(id)),
		// Consuming the iterator runs the handlers that settle the shared styles.
		liveProperties: Array.from(liveProperties ?? []),
		cssText: getCssText(),
	};
}

function attributesOf(element) {
	return [...element.attributes].map(({ name, value }) => [name, value]);
}
