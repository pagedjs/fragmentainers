/** @import { LayoutHandler } from "./handler.js" */

/**
 * Ordered list of handler classes supporting relative insertion, replacement,
 * removal, and per-flow option resolution.
 */
export class HandlerList extends Array {
	/** Shared by Fragmenter and Compositor in this window. */
	static global = new HandlerList();

	/**
	 * Register a handler class in this list. If `Cls` is already present it is
	 * moved (or updated) according to the positioning option.
	 *
	 * @param {typeof LayoutHandler} Cls
	 * @param {object} [options]
	 * @param {typeof LayoutHandler} [options.before] - Insert before this class.
	 * @param {typeof LayoutHandler} [options.after] - Insert after this class.
	 * @param {typeof LayoutHandler} [options.replace] - Replace this class in place.
	 * @returns {HandlerList} This list for chaining.
	 */
	register(Cls, { before, after, replace } = {}) {
		if (typeof Cls !== "function") {
			throw new TypeError("Handler must be a class constructor");
		}
		const existing = this.indexOf(Cls);

		if (replace !== undefined) {
			const targetIndex = this.indexOf(replace);
			if (targetIndex === -1) {
				throw new Error(`Handler ${replace?.name ?? String(replace)} is not registered`);
			}
			if (existing !== -1 && existing !== targetIndex) {
				this.splice(existing, 1);
				const adjusted = this.indexOf(replace);
				this.splice(adjusted, 1, Cls);
			} else {
				this.splice(targetIndex, 1, Cls);
			}
			return this;
		}

		if (before !== undefined && after !== undefined) {
			throw new Error("Specify only one of before, after, or replace");
		}

		const target = before ?? after;
		if (before !== undefined || after !== undefined) {
			if (!this.includes(target)) {
				throw new Error(`Handler ${target?.name ?? String(target)} is not registered`);
			}
			if (target === Cls) return this;
			if (existing !== -1) this.splice(existing, 1);
			this.splice(this.indexOf(target) + (after === undefined ? 0 : 1), 0, Cls);
			return this;
		}

		if (existing === -1) {
			this.push(Cls);
		}
		return this;
	}

	/**
	 * Remove a handler class from this list if present.
	 *
	 * @param {typeof LayoutHandler} Cls
	 * @returns {HandlerList} This list for chaining.
	 */
	unregister(Cls) {
		const index = this.indexOf(Cls);
		if (index !== -1) {
			this.splice(index, 1);
		}
		return this;
	}

	/**
	 * Resolve a per-flow or per-preview `handlers` option against a global list.
	 *
	 * - `undefined`/`null`: returns a copy of `globalList`.
	 * - `Array`: appends the entries to a copy of `globalList`.
	 * - `Function`: invokes `option(copy)` and returns the result as a `HandlerList`.
	 *
	 * @param {Iterable<typeof LayoutHandler>} globalList
	 * @param {Array<typeof LayoutHandler>|((list: HandlerList) => Iterable<typeof LayoutHandler>)|null|undefined} option
	 * @returns {HandlerList}
	 */
	static resolve(globalList, option) {
		const base = new HandlerList(...globalList);
		if (option == null) return base;
		if (Array.isArray(option)) {
			base.push(...option);
			return base;
		}
		if (typeof option === "function") {
			const next = option(base);
			if (!next || typeof next[Symbol.iterator] !== "function") {
				throw new TypeError("options.handlers callback must return an iterable of handler classes");
			}
			return next instanceof HandlerList ? next : new HandlerList(...next);
		}
		throw new TypeError("options.handlers must be an array or a function");
	}
}
