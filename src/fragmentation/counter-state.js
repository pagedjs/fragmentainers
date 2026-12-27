import { findChildBreakToken } from "./tokens.js";
import { rendersNothing } from "./fragment.js";
import { ensureFlowContext } from "./flow-context.js";
import { isMeasuredWhole } from "../layout/layout-helpers.js";
import { Measurer } from "../measurement/measurer.js";
import { isPseudoElement } from "../measurement/passes/pseudo-elements.js";
import { generatedText } from "../styles/counter-style.js";
import { walkSheets } from "../styles/walk-rules.js";

const COUNTER_PROPERTIES = ["counter-reset", "counter-set", "counter-increment"];
const COUNTER_DECLARATION = /counter-(reset|set|increment)\s*:/i;

/**
 * Whether any element-level rule in the sheets declares a counter operation.
 * Page rules are left out: an @page counter operation is applied by the page
 * resolver, not by an element.
 *
 * @param {CSSStyleSheet[]} sheets
 * @returns {boolean}
 */
export function declaresCounters(sheets) {
	let found = false;
	walkSheets(sheets, (rule) => {
		if (found || rule instanceof CSSPageRule || !rule.style) return;
		if (COUNTER_PROPERTIES.some((name) => rule.style.getPropertyValue(name) !== "")) {
			found = true;
		} else if (rule.cssRules?.length > 0 && COUNTER_DECLARATION.test(rule.cssText)) {
			// The rule walk stops at style rules: nested rules are read from the text.
			found = true;
		}
	});
	return found;
}

/**
 * Read the names of the counter styles that stylesheets define.
 *
 * @param {CSSStyleSheet[]} sheets
 * @returns {Set<string>} Lowercase names of the `@counter-style` rules
 */
export function readCounterStyles(sheets) {
	const names = new Set();
	walkSheets(sheets, (rule) => {
		if (rule instanceof window.CSSCounterStyleRule) names.add(rule.name.toLowerCase());
	});
	return names;
}

/** @import { Fragment } from "./fragment.js" */
/** @import { BreakToken } from "./tokens.js" */

const ROOT_SCOPE = Symbol("counter-root-scope");
const DOCUMENT_SCOPE = Symbol("counter-document-scope");

function isTrackedCounter(name) {
	return name !== "list-item";
}

/**
 * Parse a CSS counter directive string (from getComputedStyle) into
 * an array of { name, value } entries.
 *
 * @param {string|null} value - CSS computed value
 * @param {number} [defaultValue=0] - Value used when an integer is omitted
 * @returns {{ name: string, value: number }[]}
 */
export function parseCounterDirective(value, defaultValue = 0) {
	if (!value || value === "none") return [];

	const tokens = value.trim().split(/\s+/);
	const entries = [];

	for (let i = 0; i < tokens.length; i++) {
		const name = tokens[i];
		const next = tokens[i + 1];
		const hasInteger = next !== undefined && /^[+-]?\d+$/.test(next);
		if (hasInteger) i++;
		if (isTrackedCounter(name)) {
			entries.push({ name, value: hasInteger ? Number(next) : defaultValue });
		}
	}

	return entries;
}

/**
 * Immutable scoped counter values captured at a fragmentainer boundary.
 * Produced by `CounterState.snapshot()` and stored on `Fragment.counterState`.
 *
 * `values` is the innermost scalar projection that seeds a fragmentainer's
 * `counter-set`; `frames` keeps the outer-to-inner stacks that make a restore
 * lossless. The scope identities in `frames` are object references, so a
 * structural copy (spread, structuredClone, serialization) cannot carry them:
 * `restore` rejects anything but an instance instead of silently flattening
 * every counter into the root scope.
 *
 * @returns {CounterSnapshot} Immutable counter snapshot
 */
export class CounterSnapshot {
	/** @type {Readonly<Record<string, number>>} */
	values;

	/** @type {Map<string, ReadonlyArray<Readonly<{ value: number, scope: object|symbol }>>>} */
	frames;

	/**
	 * The frames of boxes that continue beside the last one walked, by box:
	 * table cells, flex items and grid items each count on their own.
	 *
	 * @type {Map<Element, Map<string, ReadonlyArray<Readonly<{ value: number, scope: object|symbol }>>>>}
	 */
	suspended;

	/**
	 * @param {Map<string, CounterFrame[]>} counters - The accumulator's live
	 *   stacks. Frames are copied and frozen so later counter operations
	 *   cannot reach an already-recorded snapshot.
	 * @param {Map<Element, Map<string, CounterFrame[]>>} [suspended]
	 * @param {Map<Element, CounterSnapshot>} [starts]
	 */
	constructor(counters, suspended = new Map(), starts = new Map()) {
		const values = {};
		const freeze = (stacks) => new Map([...stacks].map(([name, stack]) =>
			[name, Object.freeze(stack.map((frame) => Object.freeze({ ...frame })))]));
		const frames = freeze(counters);
		for (const [name, stack] of frames) values[name] = stack.at(-1).value;
		this.values = Object.freeze(values);
		this.frames = frames;
		this.suspended = new Map([...suspended].map(([box, stacks]) => [box, freeze(stacks)]));
		/** @type {Map<Element, CounterSnapshot>} The counters before each continuing box measured whole */
		this.starts = new Map(starts);
		Object.freeze(this);
	}

	/**
	 * @param {string} name
	 * @returns {number} Innermost value, or zero when the counter does not exist.
	 */
	value(name) {
		return this.frames.get(name)?.at(-1)?.value ?? 0;
	}

	/**
	 * @param {string} name
	 * @returns {number[]} Outer-to-inner values, empty when the counter does not exist.
	 */
	stack(name) {
		return (this.frames.get(name) ?? []).map(({ value }) => value);
	}
}

/**
 * One counter instance. `scope` is the element whose subtree sees it, and
 * `creator` the element whose operation made it.
 *
 * @typedef {{ value: number, scope: object|symbol, creator: object|null }} CounterFrame
 */

function isInside(scope, element) {
	return !!scope?.nodeType && element.contains(scope);
}

/**
 * Scoped CSS counter accumulator.
 *
 * Each name owns an outer-to-inner stack of frames. Sibling resets replace
 * one another while descendant resets nest.
 *
 * @returns {CounterState} Empty scoped counter accumulator
 */
export class CounterState {
	/** @type {Map<string, CounterFrame[]>} */
	#counters = new Map();
	/** @type {Map<Element, Map<string, CounterFrame[]>>} */
	#suspended = new Map();
	/** @type {Map<Element, CounterSnapshot>} */
	#starts = new Map();

	/**
	 * Drop counter instances whose DOM scope does not contain `element`.
	 * This covers box-tree flattening such as display: contents, where the
	 * element that owns a counter scope has no LayoutNode to close it.
	 *
	 * @param {Element} element
	 */
	prepareForElement(element) {
		if (!element || this.#counters.size === 0) return;
		for (const [name, frames] of this.#counters) {
			const kept = frames.filter(({ scope }) => {
				if (scope === ROOT_SCOPE || typeof scope?.contains !== "function") return true;
				return scope === element || scope.contains(element);
			});
			if (kept.length === frames.length) continue;
			if (kept.length > 0) this.#counters.set(name, kept);
			else this.#counters.delete(name);
		}
	}

	/**
	 * Remove counter instances created for children of a completed scope.
	 * @param {object|symbol} scope
	 */
	closeScope(scope) {
		if (!scope) return;
		for (const [name, frames] of this.#counters) {
			const kept = frames.filter((frame) =>
				frame.scope !== scope && !(scope.nodeType && isInside(frame.scope, scope)));
			if (kept.length > 0) this.#counters.set(name, kept);
			else this.#counters.delete(name);
		}
	}

	/**
	 * Set aside the counters of a box that continues on the next
	 * fragmentainer, before the boxes beside it are walked. One the box made
	 * itself also stays in place, as those boxes see it.
	 *
	 * @param {Element} box
	 * @returns {void}
	 */
	suspend(box) {
		if (this.#suspended.has(box)) return;
		const held = new Map();
		for (const [name, frames] of this.#counters) {
			const own = frames.filter(({ scope, creator }) => creator === box || isInside(scope, box));
			if (own.length === 0) continue;
			held.set(name, own.map((frame) => ({ ...frame })));
			const kept = frames.filter(({ scope }) => !isInside(scope, box));
			if (kept.length > 0) this.#counters.set(name, kept);
			else this.#counters.delete(name);
		}
		if (held.size > 0) this.#suspended.set(box, held);
	}

	/**
	 * Take up the counters set aside for a box, when its next fragment is
	 * walked. They replace those a sibling left in the same scope.
	 *
	 * @param {Element} box
	 * @returns {void}
	 */
	resume(box) {
		const held = this.#suspended.get(box);
		if (!held) return;
		this.#suspended.delete(box);
		this.prepareForElement(box);
		for (const [name, frames] of held) {
			const outer = (this.#counters.get(name) ?? []).filter(({ scope }) => scope !== frames[0].scope);
			this.#counters.set(name, [...outer, ...frames]);
		}
	}

	/**
	 * Create counters in the current scope. A later sibling reset at the same
	 * scope replaces that counter instance; a descendant reset pushes one.
	 * CSS Lists 3 §4.3: an element inherits a counter from its parent before
	 * one from a sibling, so where an ancestor has the counter, a reset is
	 * seen inside its own element only.
	 * @param {ReturnType<typeof parseCounterDirective>} entries
	 * @param {object|symbol} [scope]
	 * @param {object|null} [creator] - The element with the reset
	 */
	applyReset(entries, scope = ROOT_SCOPE, creator = null) {
		for (const { name, value } of entries) {
			if (!isTrackedCounter(name)) continue;
			const frames = this.#counters.get(name) ?? [];
			const sibling = frames.findIndex((frame) => frame.scope === scope && frame.creator !== scope);
			if (sibling !== -1) frames.splice(sibling);
			const isLocal = sibling === -1 && creator && frames.length > 0;
			frames.push({ value, scope: isLocal ? creator : scope, creator });
			this.#counters.set(name, frames);
		}
	}

	/**
	 * Set the innermost counter, creating it in the current scope when absent.
	 * @param {ReturnType<typeof parseCounterDirective>} entries
	 * @param {object|symbol} [scope]
	 * @param {object|null} [creator] - The element with the operation
	 */
	applySet(entries, scope = ROOT_SCOPE, creator = null) {
		for (const { name, value } of entries) {
			if (!isTrackedCounter(name)) continue;
			const frames = this.#counters.get(name);
			if (frames?.length) frames[frames.length - 1].value = value;
			else this.#counters.set(name, [{ value, scope, creator }]);
		}
	}

	/**
	 * Increment the innermost counter, creating it from zero when absent.
	 * @param {ReturnType<typeof parseCounterDirective>} entries
	 * @param {object|symbol} [scope]
	 * @param {object|null} [creator] - The element with the operation
	 */
	applyIncrement(entries, scope = ROOT_SCOPE, creator = null) {
		for (const { name, value } of entries) {
			if (!isTrackedCounter(name)) continue;
			const frames = this.#counters.get(name);
			if (frames?.length) frames[frames.length - 1].value += value;
			else this.#counters.set(name, [{ value, scope, creator }]);
		}
	}

	/**
	 * Return the innermost value, or zero when the counter does not exist.
	 * @param {string} name
	 */
	value(name) {
		return this.#counters.get(name)?.at(-1)?.value ?? 0;
	}

	/**
	 * Return a frozen outer-to-inner value stack.
	 * @param {string} name
	 */
	values(name) {
		return Object.freeze((this.#counters.get(name) ?? []).map(({ value }) => value));
	}

	/**
	 * Capture the scoped stacks for a fragmentainer boundary.
	 *
	 * @returns {CounterSnapshot}
	 */
	snapshot() {
		return new CounterSnapshot(this.#counters, this.#suspended, this.#starts);
	}

	/**
	 * Keep the counters as they are before a box, until it ends.
	 *
	 * @param {Element} box
	 * @returns {void}
	 */
	markStart(box) {
		this.#starts.set(box, new CounterSnapshot(this.#counters, this.#suspended));
	}

	/**
	 * @param {Element} box
	 * @returns {void}
	 */
	clearStart(box) {
		this.#starts.delete(box);
	}

	/**
	 * Replace all state with the frames a snapshot recorded.
	 *
	 * @param {CounterSnapshot|null} snapshot
	 * @throws {TypeError} Anything else has lost the scope identities a lossless
	 *   restore needs, so it is refused rather than restored flat.
	 */
	restore(snapshot) {
		this.#counters.clear();
		this.#suspended.clear();
		this.#starts.clear();
		if (!snapshot) return;
		if (!(snapshot instanceof CounterSnapshot)) {
			throw new TypeError("CounterState.restore expects a CounterSnapshot");
		}

		const thaw = (stacks) =>
			new Map([...stacks].map(([name, stack]) => [name, stack.map((frame) => ({ ...frame }))]));
		this.#counters = thaw(snapshot.frames);
		for (const [box, stacks] of snapshot.suspended) this.#suspended.set(box, thaw(stacks));
		for (const [box, start] of snapshot.starts) this.#starts.set(box, start);
	}

	/** @returns {boolean} True if no counters have been tracked. */
	isEmpty() {
		return this.#counters.size === 0 && this.#suspended.size === 0;
	}
}

function childScope(node, parentScope) {
	return node.element ?? node ?? parentScope;
}

// Chromium scopes a counter to the parent that generates a box, so one made
// inside a display: contents element goes on after it.
function boxParent(element, { contentRoot, measurer }) {
	let parent = element.parentElement;
	while (parent && parent !== contentRoot && measurer.counterStyle(parent).display === "contents") {
		parent = parent.parentElement;
	}
	return parent;
}

// The measurer replaces its content slot on reattach, so operations on the
// document's own children key to a sentinel instead of that element.
function scopeFor(node, parentScope, depth, walk) {
	if (depth === 0) return ROOT_SCOPE;
	const parent = node.element ? boxParent(node.element, walk) : null;
	if (parent ? parent === walk.contentRoot : depth === 1) return DOCUMENT_SCOPE;
	return parent ?? parentScope ?? ROOT_SCOPE;
}

// Counters whose value the walk does not hold: `list-item` belongs to the
// browser, and page numbers settle after the fragment's text is read.
const UNRESOLVED_COUNTERS = new Set(["list-item", "page", "pages"]);

/**
 * What reading the live texts of materialized pseudos needs.
 *
 * @typedef {object} PseudoTextReader
 * @property {Map<Element, string>} texts - Receives the text of each
 *   materialized pseudo whose `content` is live, read from computed style
 * @property {(pseudo: Element) => string|undefined} earlierText - The text
 *   a pseudo had on an earlier fragmentainer
 * @property {Set<string>} counterStyles - Lowercase names of the counter
 *   styles the author defines
 */

/**
 * Walk a fragment tree in document order, applying counter operations.
 * Continuations do not repeat their operations. Completed fragments close
 * counter instances created by their descendants; continuing fragments retain
 * them for the next fragmentainer snapshot.
 *
 * @param {Fragment} fragment - Root fragment of the tree
 * @param {BreakToken|null} inputBreakToken
 * @param {CounterState} counterState
 * @param {Element|null} [contentRoot] - The element whose children are the
 *   document's top-level content; operations on those children key to a scope
 *   that survives measurer reattachment.
 * @param {Function|null} [applyPageCounter] Apply source page operations to the canonical page counter.
 * @param {PseudoTextReader|null} [pseudos]
 * @param {Measurer} [measurer] - Has the styles of the elements without a layout node
 * @returns {void}
 */
export function walkFragmentTree(
	fragment, inputBreakToken, counterState, contentRoot = null, applyPageCounter = null, pseudos = null, measurer = new Measurer(),
) {
	const walk = { counterState, contentRoot, applyPageCounter, pseudos, measurer };
	walkFragment(fragment, inputBreakToken, walk, ROOT_SCOPE, 0);
}

/**
 * Read the live pseudo texts of a tree whose place among the document's
 * counters is not known, such as a parallel flow's. Those that show a
 * counter are left out.
 *
 * @param {Fragment} fragment - Root fragment of the tree
 * @param {BreakToken|null} inputBreakToken
 * @param {PseudoTextReader} pseudos
 * @param {Measurer} [measurer]
 * @returns {void}
 */
export function readPseudoTexts(fragment, inputBreakToken, pseudos, measurer = new Measurer()) {
	const walk = { counterState: null, contentRoot: null, applyPageCounter: null, pseudos, measurer };
	walkFragment(fragment, inputBreakToken, walk, ROOT_SCOPE, 0);
}

/**
 * @typedef {object} CounterWalk
 * @property {CounterState|null} counterState
 * @property {Element|null} contentRoot
 * @property {Function|null} applyPageCounter
 * @property {PseudoTextReader|null} pseudos
 * @property {Measurer} measurer
 * @property {boolean} [isRead] - Whether the texts of the pseudos are read already
 */

/** Whether a table shows its groups and captions in another order than the source has. */
function isReordered(node) {
	return node.isTable && node.children.some((child, i, children) => {
		const previous = children[i - 1]?.element;
		return child.isTableFooterGroup ||
			(previous && child.element?.compareDocumentPosition(previous) & Node.DOCUMENT_POSITION_FOLLOWING);
	});
}

/**
 * @param {Fragment} fragment
 * @param {BreakToken|null} inputBreakToken
 * @param {CounterWalk} walk
 * @param {object|symbol} parentScope
 * @param {number} depth - Distance from the root fragment
 */
function walkFragment(fragment, inputBreakToken, walk, parentScope, depth) {
	const node = fragment.node;
	if (!node || rendersNothing(fragment, inputBreakToken)) return;
	if (fragment.isRepeated) {
		// The content counted where it was first laid out.
		if (walk.pseudos) repeatPseudoTexts(walk.pseudos, node.element);
		return;
	}

	// A break-before token means the node produced no fragment on the previous
	// fragmentainer, so its operations have not run yet.
	const isContinuation = inputBreakToken !== null && !inputBreakToken.isBreakBefore &&
		(inputBreakToken.consumedBlockSize > 0 || inputBreakToken.textOffset > 0 || inputBreakToken.isAtBlockEnd);

	if (walk.counterState && node.element) {
		if (!fragment.breakToken) walk.counterState.clearStart(node.element);
		else if (!isContinuation && isMeasuredWhole(node)) walk.counterState.markStart(node.element);
	}
	if (!isContinuation) {
		applyOperations(walk, node.element ?? node, node, scopeFor(node, parentScope, depth, walk));
	}
	if (node.isInlineNode) {
		if (node.inlineItemsData?.items) walkInlineContent(fragment, inputBreakToken, walk);
	} else if (node.element) {
		readPseudoText(walk, node.element);
		// A leaf is composed with everything inside it.
		if (depth > 0 && !isContinuation && !fragment.hasBlockChildren) walkDescendants(walk, node.element);
	}

	if (walk.counterState && walk.pseudos && !walk.isRead && isReordered(node)) {
		// CSS Lists 3 §4: counters follow the source, so all of the table counts before its first page shows any.
		if (!isContinuation) {
			const before = walk.counterState.snapshot();
			walkDescendants({ ...walk, applyPageCounter: walk.applyPageCounter && (() => {}) }, node.element);
			walk.counterState.restore(before);
		}
		walk = { ...walk, isRead: true };
	}

	const ownScope = depth === 0 ? DOCUMENT_SCOPE : childScope(node, parentScope);
	const boxes = childBoxes(fragment, inputBreakToken);
	for (const { box, resumes } of boxes) {
		if (resumes) walk.counterState?.suspend(box);
	}
	boxes.forEach(({ child, childBT, box, resumes }, index) => {
		if (resumes) walk.counterState?.resume(box);
		walkFragment(child, childBT, walk, ownScope, depth + 1);
		if (box && child.breakToken && index < boxes.length - 1) walk.counterState?.suspend(box);
	});

	// A counter created by an element also covers that element's following
	// siblings, so a completed fragment closes only what its children created.
	// Document-level counters have no such end: the root never closes them.
	if (depth > 0 && fragment.breakToken === null) walk.counterState?.closeScope(ownScope);
}

/**
 * The boxes inside a fragment. Columns, grid rows and flex lines are no boxes
 * of their own: what they hold belongs to the container.
 *
 * @param {Fragment} fragment
 * @param {BreakToken|null} inputBreakToken
 * @returns {{ child: Fragment, childBT: BreakToken|null, box: Element|null, resumes: boolean }[]}
 *   Per box its fragment, that fragment's incoming token, its element and
 *   whether it has an earlier fragment
 */
function childBoxes(fragment, inputBreakToken) {
	const { node, multicolData, childFragments } = fragment;
	if (multicolData) {
		// Columns are fragmentainers: each resumes where the last one broke.
		let columnBT = inputBreakToken?.childBreakTokens?.[0] ?? null;
		return childFragments.flatMap((column) => {
			const boxes = childBoxes(column, columnBT);
			columnBT = column.breakToken;
			return boxes;
		});
	}
	const taken = inputBreakToken ? new Set() : null;
	return childFragments.flatMap((child) => {
		if (!child.node) return [];
		const childBT = findChildBreakToken(inputBreakToken, child.node, taken);
		if (child.node === node) return childBoxes(child, childBT);
		const box = child.node.isInlineNode ? null : child.node.element ?? null;
		return [{ child, childBT, box, resumes: !!box && !!childBT && !childBT.isBreakBefore }];
	});
}

function walkInlineContent(fragment, inputBreakToken, walk) {
	for (const { element, isAtomic, isContinuation } of fragment.inlineElements(inputBreakToken)) {
		if (!isContinuation) applyElement(walk, element);
		readPseudoText(walk, element);
		if (isAtomic) walkDescendants(walk, element);
	}
}

function walkDescendants(walk, element) {
	for (const child of element.children) {
		if (!(child instanceof HTMLElement) || !applyElement(walk, child)) continue;
		readPseudoText(walk, child);
		walkDescendants(walk, child);
	}
}

/**
 * Apply the counter operations of an element that has no layout node.
 *
 * @returns {boolean} False when the element is not rendered: CSS Lists 3
 *   §4.6 gives it no effect on counters.
 */
function applyElement(walk, element) {
	const { display, counterReset, counterSet, counterIncrement } = walk.measurer.counterStyle(element);
	if (display === "none") return false;
	const directives = { counterReset, counterSet, counterIncrement };
	const parent = boxParent(element, walk);
	const scope = parent === walk.contentRoot && parent ? DOCUMENT_SCOPE : parent ?? ROOT_SCOPE;
	applyOperations(walk, element, directives, scope);
	return true;
}

function applyOperations({ counterState, applyPageCounter }, element, directives, scope) {
	if (!counterState) return;
	if (element.nodeType) counterState.prepareForElement(element);

	const { counterReset = "none", counterSet = "none", counterIncrement = "none" } = directives;
	if (counterReset === "none" && counterSet === "none" && counterIncrement === "none") return;
	const operations = {
		reset: parseCounterDirective(counterReset),
		set: parseCounterDirective(counterSet),
		increment: parseCounterDirective(counterIncrement, 1),
	};
	if (applyPageCounter) {
		applyPageCounter(Object.fromEntries(Object.entries(operations).map(([kind, entries]) =>
			[kind, entries.filter(({ name }) => name === "page")])));
		for (const kind of Object.keys(operations)) operations[kind] = operations[kind].filter(({ name }) => name !== "page");
	}

	// CSS Lists 3 §4: reset creates instances, increment changes their
	// values, and set supplies the final value used on this element.
	if (operations.reset.length > 0) counterState.applyReset(operations.reset, scope, element);
	if (operations.increment.length > 0) counterState.applyIncrement(operations.increment, scope, element);
	if (operations.set.length > 0) counterState.applySet(operations.set, scope, element);
}

function repeatPseudoTexts({ texts, earlierText }, element) {
	for (const pseudo of element.querySelectorAll("frag-pseudo")) {
		const text = earlierText(pseudo);
		if (text !== undefined) texts.set(pseudo, text);
	}
}

/**
 * Resolve the `content` a materialized pseudo element generates in turn.
 *
 * @param {CounterWalk} walk
 * @param {Element} element
 */
function readPseudoText({ counterState, pseudos, isRead, measurer }, element) {
	if (!pseudos || !isPseudoElement(element) || element.textContent !== "") return;
	if (isRead) {
		const text = pseudos.texts.get(element) ?? pseudos.earlierText(element);
		if (text !== undefined) pseudos.texts.set(element, text);
		return;
	}
	const stackOf = (name) =>
		!counterState || UNRESOLVED_COUNTERS.has(name) ? null : counterState.values(name);
	const text = generatedText(measurer.liveContent(element), stackOf, pseudos.counterStyles);
	if (text !== null) pseudos.texts.set(element, text);
}

/**
 * Restore counters inside the publication tree's continuation scopes.
 * Counter operations on a shadow host do not seed its slotted content.
 * @param {DocumentFragment} content Composed publication content.
 * @param {Fragment} fragment Current fragment.
 * @param {CounterSnapshot|null} snapshot Previous committed counter state.
 * @returns {void}
 */
export function restoreComposedCounters(content, fragment, snapshot) {
	if (!snapshot || !fragment.node) return;
	const cloneMap = ensureFlowContext(fragment.node).cloneMap;
	const clones = new Map();
	for (const clone of content.querySelectorAll("*")) {
		const source = cloneMap.get(clone);
		if (source && !clones.has(source)) clones.set(source, clone);
	}
	const nodes = new Map();
	const visit = (current) => {
		if (current.node?.element) nodes.set(current.node.element, current.node);
		for (const child of current.childFragments) visit(child);
	};
	visit(fragment);
	const seeds = new Map();
	const seed = (stacks, targetOf) => {
		for (const [name, frames] of stacks) {
			if (name === "page") continue;
			for (const frame of frames) {
				const target = targetOf(frame);
				if (!target) continue;
				const entries = seeds.get(target) ?? new Map();
				entries.set(name, frame.value);
				seeds.set(target, entries);
			}
		}
	};
	// Seeding the clone of a counter's scope keeps the restored counter active
	// across every continued child in that scope.
	seed(snapshot.frames, ({ scope }) =>
		scope === ROOT_SCOPE || scope === DOCUMENT_SCOPE ? content.firstElementChild : clones.get(scope));
	// Boxes side by side can each have made a counter in their parent's scope.
	for (const [box, stacks] of snapshot.suspended) {
		seed(stacks, ({ scope }) => clones.get(isInside(scope, box) ? scope : box));
	}
	for (const [target, entries] of seeds) {
		const sourceNode = nodes.get(cloneMap.get(target));
		const reset = target.hasAttribute("data-split-from") ? "none" : sourceNode?.counterReset ?? "none";
		for (const { name } of parseCounterDirective(reset)) entries.delete(name);
		const values = [...entries].map(([name, value]) => `${name} ${value}`);
		if (reset !== "none") values.push(reset);
		if (values.length) target.style.setProperty("counter-reset", values.join(" "), "important");
	}
}
