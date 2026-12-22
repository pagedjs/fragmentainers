import { test, expect } from "../browser-fixture.js";

test.describe("FixedPosition.matches", () => {
	test("returns true for a position: fixed node", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { FixedPosition } = await import("/src/handlers/fixed-position.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="position:fixed;top:0;height:100px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);
			const mod = new FixedPosition();
			const match = mod.claimChild({ child: root.children[0] });
			container.remove();
			return match;
		});
		expect(result).toBe(true);
	});

	test("returns false for a regular block node", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { FixedPosition } = await import("/src/handlers/fixed-position.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:100px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);
			const mod = new FixedPosition();
			const match = mod.claimChild({ child: root.children[0] });
			container.remove();
			return match;
		});
		expect(result).toBe(false);
	});
});

test.describe("FixedPosition.prepareContent", () => {
	test("marks top-level fixed elements as data-frag-persistent", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { FixedPosition } = await import("/src/handlers/fixed-position.js");

			const content = document.createDocumentFragment();
			const fixed = document.createElement("div");
			fixed.style.position = "fixed";
			const regular = document.createElement("div");
			content.append(fixed, regular);

			const mod = new FixedPosition();
			mod.prepareContent({ content: content });

			return {
				fixed: fixed.hasAttribute("data-frag-persistent"),
				regular: regular.hasAttribute("data-frag-persistent"),
			};
		});

		expect(result.fixed).toBe(true);
		expect(result.regular).toBe(false);
	});

	test("clears its own stale marker on re-run but keeps a caller's", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { FixedPosition } = await import("/src/handlers/fixed-position.js");
			const { markPersistent } = await import("/src/markers.js");

			const content = document.createDocumentFragment();
			const wasFixed = document.createElement("div");
			wasFixed.style.position = "fixed";
			const callerMarked = document.createElement("div");
			markPersistent(callerMarked);
			content.append(wasFixed, callerMarked);

			const mod = new FixedPosition();
			mod.prepareContent({ content: content });
			const afterFirst = wasFixed.getAttribute("data-frag-persistent");

			// Style changed between runs: no longer fixed.
			wasFixed.style.position = "";
			mod.prepareContent({ content: content });

			return {
				afterFirst,
				wasFixedStill: wasFixed.hasAttribute("data-frag-persistent"),
				callerKept: callerMarked.hasAttribute("data-frag-persistent"),
			};
		});

		expect(result.afterFirst).toBe("fixed-position");
		expect(result.wasFixedStill).toBe(false);
		expect(result.callerKept).toBe(true);
	});
});

test.describe("FixedPosition.layout", () => {
	test("does not reserve space for a top-anchored fixed element", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");
			const { FixedPosition } = await import("/src/handlers/fixed-position.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="position:fixed;top:0;height:80px;margin:0;padding:0"></div>
        <div style="height:300px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});

			const mod = new FixedPosition();
			const res = mod.beforeFragmentLayout({ node: root, constraintSpace: cs });
			container.remove();
			return {
				reservedBlockStart: res?.reserved?.blockStart ?? 0,
				reservedBlockEnd: res?.reserved?.blockEnd ?? 0,
				hasData: res?.data != null,
			};
		});
		expect(result.reservedBlockStart).toBe(0);
		expect(result.reservedBlockEnd).toBe(0);
		expect(result.hasData).toBe(true);
	});

	test("does not reserve space for a bottom-anchored fixed element", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");
			const { FixedPosition } = await import("/src/handlers/fixed-position.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="position:fixed;bottom:0;height:60px;margin:0;padding:0"></div>
        <div style="height:300px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});

			const mod = new FixedPosition();
			const res = mod.beforeFragmentLayout({ node: root, constraintSpace: cs });
			container.remove();
			return {
				reservedBlockStart: res?.reserved?.blockStart ?? 0,
				reservedBlockEnd: res?.reserved?.blockEnd ?? 0,
			};
		});
		expect(result.reservedBlockStart).toBe(0);
		expect(result.reservedBlockEnd).toBe(0);
	});

	test("does not reserve space for both top and bottom fixed elements", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");
			const { FixedPosition } = await import("/src/handlers/fixed-position.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="position:fixed;top:0;height:80px;margin:0;padding:0"></div>
        <div style="position:fixed;bottom:0;height:60px;margin:0;padding:0"></div>
        <div style="height:300px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});

			const mod = new FixedPosition();
			const res = mod.beforeFragmentLayout({ node: root, constraintSpace: cs });
			container.remove();
			return {
				reservedBlockStart: res?.reserved?.blockStart ?? 0,
				reservedBlockEnd: res?.reserved?.blockEnd ?? 0,
			};
		});
		expect(result.reservedBlockStart).toBe(0);
		expect(result.reservedBlockEnd).toBe(0);
	});

	test("does not reserve space for overlay fixed elements", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");
			const { FixedPosition } = await import("/src/handlers/fixed-position.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="position:fixed;height:100px;margin:0;padding:0"></div>
        <div style="height:300px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});

			const mod = new FixedPosition();
			const res = mod.beforeFragmentLayout({ node: root, constraintSpace: cs });
			container.remove();
			return {
				reservedBlockStart: res?.reserved?.blockStart ?? 0,
				reservedBlockEnd: res?.reserved?.blockEnd ?? 0,
				hasData: res?.data != null,
			};
		});
		expect(result.reservedBlockStart).toBe(0);
		expect(result.reservedBlockEnd).toBe(0);
		expect(result.hasData).toBe(true);
	});

	test("returns zero reservations in column fragmentation", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_COLUMN } = await import("/src/fragmentation/constraint-space.js");
			const { FixedPosition } = await import("/src/handlers/fixed-position.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="position:fixed;top:0;height:80px;margin:0;padding:0"></div>
        <div style="height:300px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_COLUMN,
			});

			const mod = new FixedPosition();
			const res = mod.beforeFragmentLayout({ node: root, constraintSpace: cs });
			container.remove();
			return {
				reservedBlockStart: res?.reserved?.blockStart ?? 0,
				reservedBlockEnd: res?.reserved?.blockEnd ?? 0,
				dataIsAbsent: res?.data == null,
			};
		});
		expect(result.reservedBlockStart).toBe(0);
		expect(result.reservedBlockEnd).toBe(0);
		expect(result.dataIsAbsent).toBe(true);
	});

	test("returns zero reservations when no fixed elements present", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");
			const { FixedPosition } = await import("/src/handlers/fixed-position.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="height:300px;margin:0;padding:0"></div>
        <div style="height:200px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});

			const mod = new FixedPosition();
			const res = mod.beforeFragmentLayout({ node: root, constraintSpace: cs });
			container.remove();
			return {
				reservedBlockStart: res?.reserved?.blockStart ?? 0,
				reservedBlockEnd: res?.reserved?.blockEnd ?? 0,
				dataIsAbsent: res?.data == null,
			};
		});
		expect(result.reservedBlockStart).toBe(0);
		expect(result.reservedBlockEnd).toBe(0);
		expect(result.dataIsAbsent).toBe(true);
	});

	test("finds fixed elements nested inside non-fixed containers", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");
			const { FixedPosition } = await import("/src/handlers/fixed-position.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="margin:0;padding:0">
          <div style="position:fixed;top:0;height:50px;margin:0;padding:0"></div>
          <div style="height:200px;margin:0;padding:0"></div>
        </div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});

			const mod = new FixedPosition();
			const res = mod.beforeFragmentLayout({ node: root, constraintSpace: cs });
			container.remove();
			return { hasData: res?.data != null };
		});
		expect(result.hasData).toBe(true);
	});
});

test.describe("fixed position integration with createFragments", () => {
	test("fixed header leaves the full fragmentainer available for content", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="position:fixed;top:0;height:100px;margin:0;padding:0"></div>
        <div style="height:700px;margin:0;padding:0"></div>
        <div style="height:100px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});
			const fragments = createFragments(root, cs);
			container.remove();
			return { len: fragments.length, blockSize: fragments[0].blockSize };
		});
		expect(result.len).toBe(1);
		expect(result.blockSize).toBe(800);
	});

	test("fixed footer leaves the full fragmentainer available for content", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { DOMLayoutNode } = await import("/src/layout/layout-node.js");
			const { createFragments } = await import("/src/fragmentation/create-fragments.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");

			const container = document.createElement("div");
			container.style.cssText = "position:absolute;left:-9999px;width:600px";
			container.innerHTML = `<div style="margin:0;padding:0">
        <div style="position:fixed;bottom:0;height:200px;margin:0;padding:0"></div>
        <div style="height:800px;margin:0;padding:0"></div>
      </div>`;
			document.body.appendChild(container);
			const root = new DOMLayoutNode(container.firstElementChild);

			const cs = new ConstraintSpace({
				availableInlineSize: 600,
				availableBlockSize: 800,
				fragmentainerBlockSize: 800,
				fragmentationType: FRAGMENTATION_PAGE,
			});
			const fragments = createFragments(root, cs);
			container.remove();
			return { len: fragments.length };
		});
		expect(result.len).toBe(1);
	});
});

test.describe("position: fixed in paged media (browser)", () => {
	test("repeats a nested fixed subtree once before, during and after its segment", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				section + section { break-before: page; }
				.pin { position: fixed; }
			`);
			const template = document.createElement("template");
			template.innerHTML = `
				<section>one</section>
				<section>
					<div><aside class="pin" style="right: 12px !important; bottom: 0">
						<span style="position: fixed">child</span>
					</aside></div>
					<p>two</p>
				</section>
				<section>three</section>
			`;
			const source = template.content.querySelector(".pin");
			const flow = new Fragmenter(template.content, {
				width: 300, height: 200, type: "page", styles: [sheet],
			});
			try {
				const pages = [...flow.flow()];
				const { cloneMap } = flow.fragments[0].node.context;
				return pages.map((page) => {
					const pin = page.querySelector(".pin");
					return {
						pins: page.querySelectorAll(".pin").length,
						children: page.querySelectorAll("span").length,
						parent: pin?.closest("fragment-container") === page,
						position: pin?.style.position,
						right: pin?.style.right,
						priority: pin?.style.getPropertyPriority("right"),
						bottom: pin?.style.bottom,
						insetInlineStart: pin?.style.insetInlineStart,
						insetBlockEnd: pin?.style.insetBlockEnd,
						mapped: cloneMap.get(pin) === source && cloneMap.get(pin.firstElementChild) === source.firstElementChild,
					};
				});
			} finally {
				flow.destroy();
			}
		});
		expect(result).toEqual(Array(3).fill({
			pins: 1, children: 1, parent: true, position: "absolute",
			right: "12px", priority: "important", bottom: "0px", insetInlineStart: "", insetBlockEnd: "", mapped: true,
		}));
	});

	test("does not repeat overridden fixed declarations in other segments", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				section + section { break-before: page; }
				.pin { position: fixed; }
				.pin { position: static; }
				.static { position: static !important; }
				@media (max-width: 1px) { .inactive { position: fixed; } }
			`);
			const template = document.createElement("template");
			template.innerHTML = `
				<section>one</section>
				<section>
					<div class="pin">A</div>
					<div class="static" style="position: fixed">B</div>
					<div class="inactive">C</div>
					<div style="position: fixed; left: 5px">D</div>
				</section>
				<section>three</section>
			`;
			const flow = new Fragmenter(template.content, {
				width: 300, height: 200, type: "page", styles: [sheet],
			});
			try {
				return [...flow].map((page) => page.textContent.replace(/\s/g, ""));
			} finally {
				flow.destroy();
			}
		});
		expect(result).toEqual(["oneD", "ABCD", "threeD"]);
	});

	test("resolves CSS-wide position keywords before repeating in other segments", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				section + section { break-before: page; }
				@layer base { .layered { position: fixed; } }
				.layered { position: revert-layer; }
				.pin { position: fixed; }
				div.unpin { position: unset; }
				div.rolled { position: revert-layer; }
			`);
			const template = document.createElement("template");
			template.innerHTML = `
				<section>one</section>
				<section>
					<div class="layered">A</div>
					<div class="pin unpin">B</div>
					<div class="pin rolled">C</div>
					<div class="pin" style="position: revert-layer">D</div>
				</section>
				<section>three</section>
			`;
			const flow = new Fragmenter(template.content, {
				width: 300, height: 200, type: "page", styles: [sheet],
			});
			try {
				return [...flow].map((page) => page.textContent.replace(/\s/g, ""));
			} finally {
				flow.destroy();
			}
		});
		expect(result).toEqual(["oneAD", "BCAD", "threeAD"]);
	});

	test("fixed header does not reduce available page space", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");

			const template = document.createElement("template");
			template.innerHTML = `
        <div style="margin: 0; padding: 0;">
          <div style="position: fixed; top: 0; left: 0; right: 0; height: 50px; margin: 0; padding: 0;"></div>
          <div style="height: 180px; margin: 0; padding: 0;"></div>
          <div style="height: 180px; margin: 0; padding: 0;"></div>
        </div>
      `;
			const layout = new Fragmenter(template.content, {
				constraintSpace: new ConstraintSpace({
					availableInlineSize: 400,
					availableBlockSize: 400,
					fragmentainerBlockSize: 400,
					fragmentationType: FRAGMENTATION_PAGE,
				}),
			});
			const flow = layout.flow();
			const count = flow.fragmentainerCount;
			layout.destroy();
			return { count };
		});
		expect(result.count).toBe(1);
	});

	test("fixed header repeats in rendered output on every page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");

			const template = document.createElement("template");
			template.innerHTML = `
        <div style="margin: 0; padding: 0;">
          <div style="position: fixed; top: 0; left: 0; right: 0; height: 50px; margin: 0; padding: 0;" class="fixed-header"></div>
          <div style="height: 200px; margin: 0; padding: 0;"></div>
          <div style="height: 220px; margin: 0; padding: 0;"></div>
        </div>
      `;
			const layout = new Fragmenter(template.content, {
				constraintSpace: new ConstraintSpace({
					availableInlineSize: 400,
					availableBlockSize: 400,
					fragmentainerBlockSize: 400,
					fragmentationType: FRAGMENTATION_PAGE,
				}),
			});
			const flow = layout.flow();
			const count = flow.fragmentainerCount;

			const allHaveHeader = [];
			const elements = [...flow];
			for (const el of elements) {
				document.body.appendChild(el);
				const headerClone = el.querySelector(".fixed-header");
				allHaveHeader.push(headerClone !== null);
				el.remove();
			}

			layout.destroy();
			return { count, allHaveHeader };
		});
		expect(result.count).toBe(2);
		for (const has of result.allHaveHeader) {
			expect(has).toBe(true);
		}
	});

	test("fixed footer positioned at bottom of each page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");

			const template = document.createElement("template");
			template.innerHTML = `
        <div style="margin: 0; padding: 0;">
          <div style="position: fixed; bottom: 0; left: 0; right: 0; height: 50px; margin: 0; padding: 0;" class="fixed-footer"></div>
          <div style="height: 200px; margin: 0; padding: 0;"></div>
          <div style="height: 220px; margin: 0; padding: 0;"></div>
        </div>
      `;
			const layout = new Fragmenter(template.content, {
				constraintSpace: new ConstraintSpace({
					availableInlineSize: 400,
					availableBlockSize: 400,
					fragmentainerBlockSize: 400,
					fragmentationType: FRAGMENTATION_PAGE,
				}),
			});
			const flow = layout.flow();
			const count = flow.fragmentainerCount;

			const footerData = [];
			const elements = [...flow];
			for (const el of elements) {
				document.body.appendChild(el);
				const footerClone = el.querySelector(".fixed-footer");
				footerData.push({
					exists: footerClone !== null,
					bottom: footerClone ? footerClone.style.bottom : null,
					insetBlockEnd: footerClone ? footerClone.style.insetBlockEnd : null,
				});
				el.remove();
			}

			layout.destroy();
			return { count, footerData };
		});
		expect(result.count).toBe(2);
		for (const fd of result.footerData) {
			expect(fd.exists).toBe(true);
			expect(fd.bottom).toBe("0px");
			expect(fd.insetBlockEnd).toBe("");
		}
	});

	test("header and footer both repeat on every page", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");

			const template = document.createElement("template");
			template.innerHTML = `
        <div style="margin: 0; padding: 0;">
          <div style="position: fixed; top: 0; left: 0; right: 0; height: 40px; margin: 0; padding: 0;" class="header"></div>
          <div style="height: 400px; margin: 0; padding: 0;" class="first"></div>
          <div style="position: fixed; bottom: 0; left: 0; right: 0; height: 40px; margin: 0; padding: 0;" class="footer"></div>
          <div style="height: 200px; margin: 0; padding: 0;" class="second"></div>
        </div>
      `;
			const layout = new Fragmenter(template.content, {
				constraintSpace: new ConstraintSpace({
					availableInlineSize: 400,
					availableBlockSize: 400,
					fragmentainerBlockSize: 400,
					fragmentationType: FRAGMENTATION_PAGE,
				}),
			});
			const flow = layout.flow();
			const count = flow.fragmentainerCount;

			const pageData = [];
			const elements = [...flow];
			for (const el of elements) {
				document.body.appendChild(el);
				pageData.push({
					hasHeader: el.querySelector(".header") !== null,
					hasFooter: el.querySelector(".footer") !== null,
					hasFirst: el.querySelector(".first") !== null,
					hasSecond: el.querySelector(".second") !== null,
				});
				el.remove();
			}

			layout.destroy();
			return { count, pageData };
		});
		expect(result.count).toBe(2);
		expect(result.pageData).toEqual([
			{ hasHeader: true, hasFooter: true, hasFirst: true, hasSecond: false },
			{ hasHeader: true, hasFooter: true, hasFirst: false, hasSecond: true },
		]);
	});

	test("fixed header and footer overlap full-page content", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { ConstraintSpace } = await import("/src/fragmentation/constraint-space.js");
			const { FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");

			const template = document.createElement("template");
			template.innerHTML = `
        <div style="margin: 0; padding: 0;">
          <div class="header" style="position: fixed; top: 0; left: 0; right: 0; height: 20px; margin: 0; padding: 0;"></div>
          <div class="content" style="height: 400px; margin: 0; padding: 0;"></div>
          <div class="footer" style="position: fixed; bottom: 0; left: 0; right: 0; height: 20px; margin: 0; padding: 0;"></div>
        </div>
      `;
			const layout = new Fragmenter(template.content, {
				constraintSpace: new ConstraintSpace({
					availableInlineSize: 400,
					availableBlockSize: 400,
					fragmentainerBlockSize: 400,
					fragmentationType: FRAGMENTATION_PAGE,
				}),
			});
			const flow = layout.flow();
			const count = flow.fragmentainerCount;
			const [element] = [...flow];
			document.body.appendChild(element);
			const content = element.querySelector(".content").getBoundingClientRect();
			const header = element.querySelector(".header").getBoundingClientRect();
			const footer = element.querySelector(".footer").getBoundingClientRect();
			element.remove();
			layout.destroy();
			return {
				count,
				contentHeight: content.height,
				headerOffset: header.top - content.top,
				footerOffset: content.bottom - footer.bottom,
			};
		});
		expect(result).toEqual({ count: 1, contentHeight: 400, headerOffset: 0, footerOffset: 0 });
	});

	test("repeats an auto-inset box at its static position from the page it is reached on", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				body { margin: 0; }
				p { height: 50px; margin: 0; }
				section { margin-left: 40px; padding-top: 5px; }
				i { position: fixed; width: 10px; height: 10px; }
			`);
			const template = document.createElement("template");
			template.innerHTML = `<p></p><i id="early"></i><p></p><p></p>
				<section><i id="late"></i><i id="edge" style="top:0"></i></section><p></p><p></p>`;
			const flow = new Fragmenter(template.content, { width: 200, height: 120, type: "page", styles: [sheet] });
			const pages = [...flow].map((element) => {
				document.body.append(element);
				const origin = element.getBoundingClientRect();
				const at = (id) => {
					const rect = element.querySelector(`#${id}`).getBoundingClientRect();
					const top = rect.top - origin.top;
					return top < origin.height ? [rect.left - origin.left, top] : null;
				};
				const boxes = { early: at("early"), late: at("late"), edge: at("edge") };
				element.remove();
				return boxes;
			});
			flow.destroy();
			return pages;
		});
		const reached = { early: [0, 50], late: [40, 35], edge: [40, 0] };
		expect(result).toEqual([{ ...reached, late: null, edge: [0, 0] }, reached, reached]);
	});

	test("preserves non-zero authored insets relative to the fragmentainer", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { ConstraintSpace, FRAGMENTATION_PAGE } = await import("/src/fragmentation/constraint-space.js");

			const template = document.createElement("template");
			template.innerHTML = `
				<div class="top-left" style="position: fixed; top: 20px; left: 30px; width: 100px; height: 40px; margin: 0;"></div>
				<div class="bottom-right" style="position: fixed; bottom: 15px; right: 25px; width: 80px; height: 30px; margin: 0;"></div>
				<div style="height: 300px; margin: 0;"></div>
			`;
			const layout = new Fragmenter(template.content, {
				constraintSpace: new ConstraintSpace({
					availableInlineSize: 400,
					availableBlockSize: 400,
					fragmentainerBlockSize: 400,
					fragmentationType: FRAGMENTATION_PAGE,
				}),
			});
			const [el] = [...layout.flow()];
			document.body.appendChild(el);
			const pageRect = el.getBoundingClientRect();
			const tl = el.querySelector(".top-left");
			const br = el.querySelector(".bottom-right");
			const tlRect = tl.getBoundingClientRect();
			const brRect = br.getBoundingClientRect();
			el.remove();
			layout.destroy();
			return {
				tlStyle: { top: tl.style.top, left: tl.style.left, insetBlockStart: tl.style.insetBlockStart },
				brStyle: { bottom: br.style.bottom, right: br.style.right, insetBlockEnd: br.style.insetBlockEnd },
				tlOffset: { top: Math.round(tlRect.top - pageRect.top), left: Math.round(tlRect.left - pageRect.left) },
				brOffset: { bottom: Math.round(pageRect.bottom - brRect.bottom), right: Math.round(pageRect.right - brRect.right) },
			};
		});
		expect(result).toEqual({
			tlStyle: { top: "20px", left: "30px", insetBlockStart: "" },
			brStyle: { bottom: "15px", right: "25px", insetBlockEnd: "" },
			tlOffset: { top: 20, left: 30 },
			brOffset: { bottom: 15, right: 25 },
		});
	});
});
