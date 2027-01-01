import { insertWrappedRule, walkSheets } from "../styles/walk-rules.js";
import { PseudoElements } from "./passes/pseudo-elements.js";

/** @import { FlowContext } from "../fragmentation/flow-context.js" */
/** @import { ConstraintSpace } from "../fragmentation/constraint-space.js" */
/** @import { CounterSnapshot } from "../fragmentation/counter-state.js" */
/** @import { FixedBox } from "../fragmentation/fixed-boxes.js" */
/** @import { Fragment } from "../fragmentation/fragment.js" */
/** @import { BlockBreakToken } from "../fragmentation/tokens.js" */
/** @import { LayoutNode } from "../layout/layout-node-base.js" */

/**
 * What composed fragmentainers need besides a copy of the source.
 *
 * @typedef {object} PreparedContent
 * @property {{ element: Element, host: Element, resolved: string|null }[]} pseudos - Each `<frag-pseudo>` with the
 *   element whose pseudo it stands for. Clones of that host get `resolved` as their `data-frag-resolved-before` or
 *   `-after` attribute: `quote` for content with quotation marks, else an empty string, or null for no attribute.
 *   Rules from `getPseudoSheet()` hide the native pseudo of a host with the attribute.
 * @property {Map<Element, string>} refs - `data-ref` values that rewritten sibling selectors match
 */

/**
 * Gives `Fragmenter` its layout tree and measures it for each fragmentainer.
 *
 * Used as it is, the content is already a layout tree, as for
 * `createFragments()`. To measure some other way, pass a subclass as the
 * `measurer` option of `Fragmenter`. It overrides `createRoot()`, and usually
 * `load()`, `applyConstraintSpace()` and `release()`.
 */
export class Measurer {
	content;
	/** The style sheets, which after `prepare()` include the handlers' rules. */
	styles;
	context;

	/**
	 * @param {*} content - What the flow was constructed with
	 * @param {CSSStyleSheet[]} [styles]
	 * @param {FlowContext|null} [context] - Every layout node gets this as its `context`.
	 * @param {object} [_options] - The options of the `Fragmenter`, and `isPageBased`
	 */
	constructor(content, styles = [], context = null, _options = {}) {
		this.content = content;
		this.styles = styles;
		this.context = context;
	}

	/**
	 * Let the handlers read the style sheets and change the content. Not
	 * called for a layout tree.
	 *
	 * @returns {void}
	 */
	prepare() {
		const { handlers } = this.context;
		const { styles, injectedSheet } = handlers.processRules(this.styles);
		this.styles = styles;
		handlers.setInjectedSheet(injectedSheet);
		handlers.prepareContent({ content: this.content });
	}

	/**
	 * Load what layout needs, for `Fragmenter.preload()`. Layout itself is
	 * synchronous.
	 *
	 * @param {{ signal?: AbortSignal, timeout?: number }} [_options]
	 * @returns {Promise<void>}
	 */
	async load(_options) {}

	/**
	 * Get ready to measure, before the first `createRoot()`. The flow reads the
	 * margins of the root before the first `applyConstraintSpace()`, so if they
	 * depend on the space, measure against the one from here.
	 *
	 * @param {() => ConstraintSpace|null} resolveConstraintSpace - Called once
	 *   `context.axes` is right, for the space to measure against
	 * @returns {void}
	 */
	setup(resolveConstraintSpace) {
		resolveConstraintSpace();
		const { handlers, layoutPass } = this.context;
		const input = { root: this.content, segment: 0, pass: layoutPass };
		handlers.beforeMeasure(input);
		handlers.afterMeasure(input);
	}

	/**
	 * Create the layout tree. A rebuild calls it again.
	 *
	 * @returns {LayoutNode}
	 */
	createRoot() {
		this.content.context = this.context;
		return this.content;
	}

	/**
	 * Measure for the fragmentainer about to be laid out.
	 *
	 * @param {ConstraintSpace} _constraintSpace
	 * @param {object} [_options]
	 * @param {boolean} [_options.skipFlows]
	 * @param {boolean} [_options.isChanged] - Whether the content changed since it was measured
	 * @param {BlockBreakToken|null} [_options.breakToken] - Where it resumes
	 * @param {CounterSnapshot|null} [_options.counters] - Counter values at that break
	 * @param {FixedBox[]|null} [_options.fixedBoxes] - The boxes that later pages repeat
	 * @returns {void}
	 */
	applyConstraintSpace(_constraintSpace, _options) {}

	/**
	 * Take up measuring again after `release()`, in place of `setup()`.
	 *
	 * @param {ConstraintSpace|null} [_constraintSpace] - The space to measure against, when known
	 * @returns {void}
	 */
	reattach(_constraintSpace) {}

	/**
	 * Let go of what is only needed during layout. `reattach()` can follow.
	 *
	 * @returns {{ content: * }}
	 */
	release() {
		return { content: this.content };
	}

	/**
	 * Undo changes to the content, once the handlers have undone theirs.
	 *
	 * @param {{ content: * }} _input
	 * @returns {void}
	 */
	restoreContent(_input) {}

	/** @returns {void} */
	destroy() {}

	/** What the current measurement holds the content in. */
	get contentRoot() {
		return this.content;
	}

	/** Whether there is a measurement to release. */
	get isActive() {
		return false;
	}

	/** @returns {boolean} Whether a materialized pseudo can hold content only its own pseudo resolves. */
	get hasLiveContent() {
		return false;
	}

	/**
	 * What composed pages are styled with. Without it the flow composes none.
	 *
	 * @returns {{ sheets: CSSStyleSheet[] }|null}
	 */
	getContentStyles() {
		return null;
	}

	/**
	 * What a fragment tree adds to the source it is composed against.
	 *
	 * @param {(DocumentFragment|Element)[]} _roots - The content and any separate sources
	 * @returns {PreparedContent}
	 */
	getPreparedContent(_roots) {
		return { pseudos: [], refs: new Map() };
	}

	/**
	 * Rules that style each `<frag-pseudo>` as the pseudo it stands for, and
	 * hide the native one. They come from the sheets of `getContentStyles()`.
	 *
	 * @returns {CSSStyleSheet|null} Null when `prepare()` has injected them
	 */
	getPseudoSheet() {
		const contentStyles = this.getContentStyles();
		if (!contentStyles) return null;
		const pseudoElements = new PseudoElements();
		walkSheets(contentStyles.sheets, (rule, wrappers) => {
			if (rule.selectorText !== undefined) pseudoElements.matchRule({ rule, wrappers });
		});
		const rules = [];
		pseudoElements.appendRules({ rules });
		if (rules.length === 0) return null;
		const sheet = new CSSStyleSheet();
		for (const rule of rules) insertWrappedRule(sheet, rule, []);
		return sheet;
	}

	/**
	 * Whether the layout tree made this element for a box without a source. A
	 * fragment tree carries its attributes and text, and serializing throws for
	 * any other element outside the source.
	 *
	 * @param {Node} _node
	 * @returns {boolean}
	 */
	isGenerated(_node) {
		return false;
	}

	/** Index the source in document order as `context.sourceOrder`. */
	indexSource() {}

	/** Rebuild `context.styleCache`, as a rule may have changed. */
	refreshStyleCache() {}

	/**
	 * The children of the root in the current arrangement, or null when it has
	 * all of them.
	 *
	 * @returns {LayoutNode[]|null}
	 */
	get initialChildren() {
		return null;
	}

	/**
	 * The segment of the content that `breakToken` resumes in.
	 *
	 * @param {BlockBreakToken|null} _breakToken
	 * @returns {number}
	 */
	segmentFor(_breakToken) {
		return 0;
	}

	/**
	 * Arrange measurement for the fragment that resumes from `breakToken`.
	 *
	 * @param {BlockBreakToken|null} _breakToken
	 * @param {LayoutNode} _tree
	 * @returns {boolean} Whether the arrangement changed
	 */
	arrange(_breakToken, _tree) {
		return false;
	}

	/**
	 * Extend the arrangement when layout went past it.
	 *
	 * @param {Fragment} _fragment
	 * @param {BlockBreakToken|null} _breakToken
	 * @param {LayoutNode} _tree
	 * @returns {boolean} Whether the arrangement changed
	 */
	extendPastLookahead(_fragment, _breakToken, _tree) {
		return false;
	}

	/**
	 * The elements known to be `position: fixed` before layout reaches them,
	 * which every page repeats.
	 *
	 * @returns {Element[]}
	 */
	get fixedElements() {
		return [];
	}

	/** Kept on each fragment, for `rewind()`. */
	get resumePoint() {
		return null;
	}

	/**
	 * Go back to how an earlier fragment was measured.
	 *
	 * @param {*} _point - Its `resumePoint`
	 * @returns {void}
	 */
	rewind(_point) {}

	/** Put back content taken out as finished. */
	restore() {}

	/**
	 * Measure as if these floats were not there.
	 *
	 * @param {LayoutNode[]} _floats
	 * @returns {void}
	 */
	hideFloats(_floats) {}

	showFloats() {}
}
