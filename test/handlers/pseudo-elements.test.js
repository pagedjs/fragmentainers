import { test, expect } from "../browser-fixture.js";

async function inspectMaterializedPseudo(
	page,
	{ css, html, pseudo = "before", updateProperty = null, updateValue = null },
) {
	return page.evaluate(
		async ({ css: sourceCSS, html: sourceHTML, pseudo: which, updateProperty, updateValue }) => {
			const { PseudoElements } = await import("/src/measurement/passes/pseudo-elements.js");
			const sourceSheet = new CSSStyleSheet();
			sourceSheet.replaceSync(sourceCSS);
			const handler = new PseudoElements();
			handler.resetRules();
			for (const rule of sourceSheet.cssRules) {
				handler.matchRule({ rule: rule, wrappers: [] });
			}
			const companionRules = [];
			handler.appendRules({ rules: companionRules });

			const style = document.createElement("style");
			style.textContent = `${sourceCSS}\n${companionRules.join("\n")}`;
			document.head.appendChild(style);
			const root = document.createElement("div");
			root.innerHTML = sourceHTML;
			document.body.appendChild(root);
			handler.beforeMeasure({ root: root });

			const target = root.querySelector(".target");
			const synthetic = target.querySelector(
				`:scope > frag-pseudo[data-pseudo="${which}"]`,
			);
			const capture = () => ({
				text: synthetic.textContent,
				relocatedContent: getComputedStyle(synthetic, `::${which}`).content,
				originalContent: getComputedStyle(target, `::${which}`).content,
				width: target.getBoundingClientRect().width,
				controls: Object.fromEntries(
					Array.from(root.querySelectorAll("[data-control]"), (element) => [
						element.dataset.control,
						element.getBoundingClientRect().width,
					]),
				),
			});

			const before = capture();
			let after = null;
			if (updateProperty) {
				target.style.setProperty(updateProperty, updateValue);
				after = capture();
			}

			root.remove();
			style.remove();
			return { before, after };
		},
		{ css, html, pseudo, updateProperty, updateValue },
	);
}

test.describe("PseudoElements selector lists", () => {
	test("keeps a comma inside :is() intact when rewriting ::before", async ({ page }) => {
		const rules = await page.evaluate(async () => {
			const { PseudoElements } = await import("/src/measurement/passes/pseudo-elements.js");
			const sheet = new CSSStyleSheet();
			sheet.insertRule(':is(h1, h2)::before { content: "\\bb "; color: red; }');
			const handler = new PseudoElements();
			handler.resetRules();
			handler.matchRule({ rule: sheet.cssRules[0], wrappers: [] });
			const out = [];
			handler.appendRules({ rules: out });
			return out;
		});
		const styleRule = rules.find((r) => r.includes("frag-pseudo"));
		expect(styleRule).toContain(':is(h1, h2) > frag-pseudo[data-pseudo="before"]');
	});

	test("rewrites each selector in a comma-separated list", async ({ page }) => {
		const rules = await page.evaluate(async () => {
			const { PseudoElements } = await import("/src/measurement/passes/pseudo-elements.js");
			const sheet = new CSSStyleSheet();
			sheet.insertRule('h1::before, .note::before { content: "x"; color: blue; }');
			const handler = new PseudoElements();
			handler.resetRules();
			handler.matchRule({ rule: sheet.cssRules[0], wrappers: [] });
			const out = [];
			handler.appendRules({ rules: out });
			return out;
		});
		const styleRule = rules.find((r) => r.includes("frag-pseudo"));
		expect(styleRule).toContain('h1 > frag-pseudo[data-pseudo="before"]');
		expect(styleRule).toContain('.note > frag-pseudo[data-pseudo="before"]');
	});
});

async function inspectPseudoHosts(page, fixture) {
	return page.evaluate(
		async ({ css, html }) => {
			const { PseudoElements } = await import("/src/measurement/passes/pseudo-elements.js");
			const style = document.createElement("style");
			style.textContent = css;
			document.head.appendChild(style);
			const handler = new PseudoElements();
			handler.resetRules();
			for (const rule of style.sheet.cssRules) handler.matchRule({ rule, wrappers: [] });

			const root = document.createElement("div");
			root.innerHTML = html;
			document.body.appendChild(root);
			const hosts = new Set();
			const reads = [];
			const original = window.getComputedStyle;
			window.getComputedStyle = function (element, pseudo) {
				if (pseudo) {
					if (element.id) hosts.add(element.id);
					reads.push(`${element.id || element.localName}${pseudo}`);
				}
				return original.apply(this, arguments);
			};
			try {
				handler.beforeMeasure({ root });
			} finally {
				window.getComputedStyle = original;
			}
			const materialized = Array.from(
				root.querySelectorAll("frag-pseudo"),
				(synthetic) => `${synthetic.parentElement.id}::${synthetic.dataset.pseudo}`,
			);
			handler.restoreContent();
			root.remove();
			style.remove();
			return { hosts: [...hosts].sort(), reads: reads.sort(), materialized: materialized.sort() };
		},
		fixture,
	);
}

test.describe("PseudoElements host selection", () => {
	test("skips pseudo styles when no rule sets content", async ({ page }) => {
		const result = await inspectPseudoHosts(page, {
			css: "*, *::before, *::after { box-sizing: border-box; }",
			html: "<p id=\"a\"></p><p id=\"b\"></p>",
		});
		expect(result).toEqual({ hosts: [], reads: [], materialized: [] });
	});

	test("reads only the elements a content rule targets", async ({ page }) => {
		const result = await inspectPseudoHosts(page, {
			css: "*::before { box-sizing: border-box; } .note::before { content: \"x\"; }",
			html: "<p id=\"plain\"></p><p id=\"note\" class=\"note\"></p>",
		});
		expect(result).toMatchObject({ hosts: ["note"], materialized: ["note::before"] });
	});

	test("finds the host of a nested ::after rule", async ({ page }) => {
		const result = await inspectPseudoHosts(page, {
			css: ".box { & .tag::after { content: \"n\"; } @media screen { &::before { content: \"m\"; } } }",
			html: "<div id=\"box\" class=\"box\"><span id=\"tag\" class=\"tag\"></span></div><span id=\"other\" class=\"tag\"></span>",
		});
		expect(result).toMatchObject({ hosts: ["box", "tag"], materialized: ["box::before", "tag::after"] });
	});

	test("reads every element when a nested selector quotes an ampersand", async ({ page }) => {
		const result = await inspectPseudoHosts(page, {
			css: ".box { &[title=\"&\"]::before { content: \"q\"; } }",
			html: "<div id=\"box\" class=\"box\" title=\"&amp;\"></div><p id=\"plain\"></p>",
		});
		expect(result).toMatchObject({ hosts: ["box", "plain"], materialized: ["box::before"] });
	});
});

test.describe("PseudoElements style reads", () => {
	test("reads only the pseudo a rule targets", async ({ page }) => {
		const { reads } = await inspectPseudoHosts(page, {
			css: ".ln::before { content: attr(data-line); } .end::after { content: \".\"; }",
			html: "<span id=\"ln\" class=\"ln\" data-line=\"1\"></span><span id=\"end\" class=\"end\"></span>",
		});
		expect(reads).toEqual(["end::after", "ln::before"]);
	});

	test("reads the relocated pseudo only for content that is not plain text", async ({ page }) => {
		const { reads } = await inspectPseudoHosts(page, {
			css: ".n::before { content: counter(item); } .t::after { content: \"t\"; }",
			html: "<span id=\"n\" class=\"n\"></span><span id=\"t\" class=\"t\"></span>",
		});
		expect(reads).toEqual(["frag-pseudo::before", "n::before", "t::after"]);
	});

	test("skips already materialized pseudos", async ({ page }) => {
		const { reads } = await inspectPseudoHosts(page, {
			css: ".x::before { content: \"a\"; }",
			html: "<span id=\"host\" class=\"x\"><frag-pseudo data-pseudo=\"before\">a</frag-pseudo></span>",
		});
		expect(reads).toEqual([]);
	});
});

test.describe("PseudoElements content classification", () => {
	test("renders var content once and re-resolves an inline custom property", async ({ page }) => {
		const result = await inspectMaterializedPseudo(page, {
			css: `
				.target, [data-control] { display: inline-block; font: 20px/1 monospace; }
				.target { --label: "one"; }
				.target::before { content: var(--label); }
			`,
			html: `
				<span class="target"></span>
				<span data-control="one">one</span>
				<span data-control="updated">updated</span>
			`,
			updateProperty: "--label",
			updateValue: '"updated"',
		});

		expect(result.before.text).toBe("");
		expect(result.before.relocatedContent).toBe('"one"');
		expect(result.before.originalContent).toBe("none");
		expect(result.before.width).toBeCloseTo(result.before.controls.one, 1);
		expect(result.after.text).toBe("");
		expect(result.after.relocatedContent).toBe('"updated"');
		expect(result.after.width).toBeCloseTo(result.after.controls.updated, 1);
	});

	test("renders counter content once and re-resolves an inline counter reset", async ({ page }) => {
		const result = await inspectMaterializedPseudo(page, {
			css: `
				.target, [data-control] { display: inline-block; font: 20px/1 monospace; }
				.target { counter-reset: item 7; }
				.target::after { content: counter(item); }
			`,
			html: `
				<span class="target"></span>
				<span data-control="seven">7</span>
				<span data-control="updated">12345</span>
			`,
			pseudo: "after",
			updateProperty: "counter-reset",
			updateValue: "item 12345",
		});

		expect(result.before.text).toBe("");
		expect(result.before.relocatedContent).toBe("counter(item)");
		expect(result.before.originalContent).toBe("none");
		expect(result.before.width).toBeCloseTo(result.before.controls.seven, 1);
		expect(result.after.text).toBe("");
		expect(result.after.relocatedContent).toBe("counter(item)");
		expect(result.after.width).toBeCloseTo(result.after.controls.updated, 1);
	});

	// attr() resolves against the element whose pseudo is styled, so relocating
	// it would read the <frag-pseudo> and always come back empty.
	test("materializes attr content as text, read from the source element", async ({ page }) => {
		const result = await inspectMaterializedPseudo(page, {
			css: `
				.target, [data-control] { display: inline-block; font: 20px/1 monospace; }
				.target::before { content: attr(data-label); }
			`,
			html: `
				<span class="target" data-label="tagged"></span>
				<span data-control="tagged">tagged</span>
			`,
		});

		expect(result.before.text).toBe("tagged");
		expect(result.before.relocatedContent).toBe("none");
		expect(result.before.originalContent).toBe("none");
		expect(result.before.width).toBeCloseTo(result.before.controls.tagged, 1);
	});

	test("materializes attr content joined with literal strings", async ({ page }) => {
		const result = await inspectMaterializedPseudo(page, {
			css: `
				.target, [data-control] { display: inline-block; font: 20px/1 monospace; }
				.target::after { content: "[" attr(data-label) "]"; }
			`,
			html: `
				<span class="target" data-label="tagged"></span>
				<span data-control="bracketed">[tagged]</span>
			`,
			pseudo: "after",
		});

		expect(result.before.text).toBe("[tagged]");
		expect(result.before.width).toBeCloseTo(result.before.controls.bracketed, 1);
	});

	test("renders nothing for attr content whose attribute is absent", async ({ page }) => {
		const result = await inspectMaterializedPseudo(page, {
			css: `
				.target, [data-control] { display: inline-block; font: 20px/1 monospace; }
				.target::before { content: attr(data-missing); }
			`,
			html: `
				<span class="target"></span>
				<span data-control="empty"></span>
			`,
		});

		expect(result.before.text).toBe("");
		expect(result.before.width).toBeCloseTo(result.before.controls.empty, 1);
	});

	test("keeps literal content as materialized text only", async ({ page }) => {
		const result = await inspectMaterializedPseudo(page, {
			css: `
				.target, [data-control] { display: inline-block; font: 20px/1 monospace; }
				.target::before { content: "literal"; }
			`,
			html: `
				<span class="target"></span>
				<span data-control="literal">literal</span>
			`,
		});

		expect(result.before.text).toBe("literal");
		expect(result.before.relocatedContent).toBe("none");
		expect(result.before.originalContent).toBe("none");
		expect(result.before.width).toBeCloseTo(result.before.controls.literal, 1);
	});

	test("keeps an important var() rule relocated over a later literal", async ({ page }) => {
		const result = await inspectMaterializedPseudo(page, {
			css: `
				.target, [data-control] { display: inline-block; font: 20px/1 monospace; }
				.target { --label: "generated"; }
				.target::before { content: var(--label) !important; }
				.target::before { content: "literal"; }
			`,
			html: `
				<span class="target"></span>
				<span data-control="generated">generated</span>
			`,
		});

		expect(result.before.text).toBe("");
		expect(result.before.relocatedContent).toBe('"generated"');
		expect(result.before.originalContent).toBe("none");
		expect(result.before.width).toBeCloseTo(result.before.controls.generated, 1);
	});

	test("lets a later literal clear an earlier relocation rule", async ({ page }) => {
		const result = await inspectMaterializedPseudo(page, {
			css: `
				.target, [data-control] { display: inline-block; font: 20px/1 monospace; }
				.target { --label: "generated"; }
				.target::before { content: var(--label); }
				.target::before { content: "literal"; }
			`,
			html: `
				<span class="target"></span>
				<span data-control="literal">literal</span>
			`,
		});

		expect(result.before.text).toBe("literal");
		expect(result.before.relocatedContent).toBe("none");
		expect(result.before.originalContent).toBe("none");
		expect(result.before.width).toBeCloseTo(result.before.controls.literal, 1);
	});
});

test.describe("frag-pseudo element API", () => {
	async function readPseudoText(page, { css, html, pseudo = "before" }) {
		return page.evaluate(
			async ({ css: sourceCSS, html: sourceHTML, pseudo: which }) => {
				const { PseudoElements } = await import("/src/measurement/passes/pseudo-elements.js");
				const { pseudoFor, FragPseudoElement } = await import(
					"/src/components/frag-pseudo.js"
				);
				const sourceSheet = new CSSStyleSheet();
				sourceSheet.replaceSync(sourceCSS);
				const handler = new PseudoElements();
				handler.resetRules();
				for (const rule of sourceSheet.cssRules) {
					handler.matchRule({ rule: rule, wrappers: [] });
				}
				const companionRules = [];
				handler.appendRules({ rules: companionRules });

				const style = document.createElement("style");
				style.textContent = `${sourceCSS}\n${companionRules.join("\n")}`;
				document.head.appendChild(style);
				const root = document.createElement("div");
				root.innerHTML = sourceHTML;
				document.body.appendChild(root);
				handler.beforeMeasure({ root: root });

				const target = root.querySelector(".target");
				const materialized = pseudoFor(target, which);
				const result = {
					found: materialized !== null,
					upgraded: materialized instanceof FragPseudoElement,
					pseudo: materialized?.pseudo ?? null,
					text: materialized?.text ?? null,
					missingSide: pseudoFor(target, which === "before" ? "after" : "before"),
				};
				result.missingSide = result.missingSide === null;

				root.remove();
				style.remove();
				return result;
			},
			{ css, html, pseudo },
		);
	}

	test("reads text the engine materialized directly", async ({ page }) => {
		const result = await readPseudoText(page, {
			css: ".target::before { content: \"literal\"; }",
			html: "<span class=\"target\"></span>",
		});

		expect(result.found).toBe(true);
		expect(result.upgraded).toBe(true);
		expect(result.pseudo).toBe("before");
		expect(result.text).toBe("literal");
		expect(result.missingSide).toBe(true);
	});

	test("reads text the engine relocated onto the generated pseudo", async ({ page }) => {
		const result = await readPseudoText(page, {
			css: ".target { --label: \"generated\"; } .target::before { content: var(--label); }",
			html: "<span class=\"target\"></span>",
		});

		expect(result.text).toBe("generated");
	});

	test("joins the parts of multi-string relocated content", async ({ page }) => {
		const result = await readPseudoText(page, {
			css: ".target { --label: \"two\"; } .target::after { content: \"one \" var(--label); }",
			html: "<span class=\"target\"></span>",
			pseudo: "after",
		});

		expect(result.text).toBe("one two");
	});

	// Two copies of the engine on one page is a setup bug, not a supported
	// configuration: the second class never takes the name, so instanceof and
	// module state diverge between the copies. Tolerated and warned about so
	// the page keeps working instead of dying on the name clash.
	test("survives the module being loaded a second time", async ({ page }) => {
		const result = await page.evaluate(async () => {
			await import("/src/components/frag-pseudo.js");
			const warnings = [];
			const originalWarn = console.warn;
			console.warn = (...args) => warnings.push(args.join(" "));
			let error = null;
			try {
				await import("/src/components/frag-pseudo.js?duplicate");
			} catch (thrown) {
				error = String(thrown);
			} finally {
				console.warn = originalWarn;
			}
			return {
				error,
				warnings,
				defined: customElements.get("frag-pseudo") !== undefined,
			};
		});

		expect(result.error).toBe(null);
		expect(result.defined).toBe(true);
		expect(result.warnings).toHaveLength(1);
		expect(result.warnings[0]).toContain("frag-pseudo");
	});

	// A counter has no value outside a laid-out flow, and an unresolved
	// function is not text to hand back.
	test("reads unresolved counter content as empty", async ({ page }) => {
		const result = await readPseudoText(page, {
			css: ".target { counter-reset: item 7; } .target::before { content: counter(item); }",
			html: "<span class=\"target\"></span>",
		});

		expect(result.found).toBe(true);
		expect(result.text).toBe("");
	});

	// Partly resolved is still unresolved: handing back just the string parts
	// would read as "Chapter " with the number silently dropped.
	test("reads mixed string and counter content as empty", async ({ page }) => {
		const result = await readPseudoText(page, {
			css: ".target { counter-reset: item 7; } .target::before { content: \"Chapter \" counter(item); }",
			html: "<span class=\"target\"></span>",
		});

		expect(result.found).toBe(true);
		expect(result.text).toBe("");
	});
});

test.describe("native pseudo preservation", () => {
	test("skips materialization for marked native pseudos", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { PseudoElements } = await import("/src/measurement/passes/pseudo-elements.js");
			const { markNativePseudo } = await import("/src/handlers.js");

			const style = document.createElement("style");
			style.textContent = ".native::after { content: \"native\"; }";
			document.head.appendChild(style);

			const root = document.createElement("div");
			root.innerHTML = "<span class=\"native\"></span>";
			document.body.appendChild(root);

			const el = root.firstElementChild;
			markNativePseudo(el, "after");

			const handler = new PseudoElements();
			handler.resetRules();
			handler.matchRule({ rule: style.sheet.cssRules[0], wrappers: [] });
			handler.beforeMeasure({ root: root });

			const hasMaterializedPseudo = el.querySelector("frag-pseudo") !== null;
			const nativeContent = getComputedStyle(el, "::after").content;

			root.remove();
			style.remove();

			return { hasMaterializedPseudo, nativeContent };
		});

		expect(result.hasMaterializedPseudo).toBe(false);
		expect(result.nativeContent).toBe('"native"');
	});

	test("keeps a counter ::after native through the full flow pipeline", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const { markNativePseudo } = await import("/src/handlers.js");

			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				p { counter-increment: fn; }
				[data-footnote-call]::after { content: counter(fn); }
				.other::after { content: counter(fn); }
			`);

			const template = document.createElement("template");
			template.innerHTML = "<p>Text<a data-footnote-call=\"\"></a></p><p class=\"other\">More</p>";
			const call = template.content.querySelector("[data-footnote-call]");
			markNativePseudo(call, "after");

			const layout = new Fragmenter(template.content, {
				width: 400,
				height: 400,
				styles: [sheet],
			});
			const el = layout.next().value;
			document.body.appendChild(el);

			const outCall = el.querySelector("[data-footnote-call]");
			const outOther = el.querySelector(".other");
			const res = {
				callHasFragPseudo: outCall.querySelector("frag-pseudo") !== null,
				callNative: getComputedStyle(outCall, "::after").content,
				otherHasFragPseudo: outOther.querySelector("frag-pseudo") !== null,
				otherNative: getComputedStyle(outOther, "::after").content,
			};
			el.remove();
			layout.destroy();
			return res;
		});

		expect(result.callHasFragPseudo).toBe(false);
		expect(result.callNative).toBe("counter(fn)");
		expect(result.otherHasFragPseudo).toBe(true);
		expect(result.otherNative).toBe("none");
	});
});

test.describe("PseudoElements through a flow", () => {
	test("styles a split list's ::before by source position", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				body { margin: 0 }
				ul { margin: 0; padding: 0; list-style: none }
				li { height: 40px; margin: 0 }
				li::before { content: "x"; color: rgb(0, 0, 0) }
				li:nth-child(odd)::before { content: counter(list-item); color: rgb(255, 0, 0) }
			`);
			const template = document.createElement("template");
			template.innerHTML = "<ul><li>1</li><li>2</li><li>3</li><li>4</li></ul>";
			const flow = new Fragmenter(template.content, { width: 300, height: 120, styles: [sheet] });
			const pages = [...flow];
			document.body.append(...pages);
			const read = pages.map((el) =>
				[...el.querySelectorAll("li")].map((li) => {
					const synthetic = li.querySelector(':scope > frag-pseudo[data-pseudo="before"]');
					return {
						item: li.lastChild.textContent,
						color: getComputedStyle(synthetic).color,
						relocated: getComputedStyle(synthetic, "::before").content,
						native: getComputedStyle(li, "::before").content,
					};
				}),
			);
			for (const el of pages) el.remove();
			flow.destroy();
			return read;
		});
		const odd = { color: "rgb(255, 0, 0)", relocated: "counter(list-item)", native: "none" };
		const even = { color: "rgb(0, 0, 0)", relocated: "none", native: "none" };
		expect(result).toEqual([
			[{ item: "1", ...odd }, { item: "2", ...even }, { item: "3", ...odd }],
			[{ item: "4", ...even }],
		]);
	});

	test("renders a nested ::before once, styled by its rule", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				.box { &::before { content: "N"; color: rgb(0, 128, 0) } }
			`);
			const template = document.createElement("template");
			template.innerHTML = '<p class="box">Text</p>';
			const flow = new Fragmenter(template.content, { width: 300, height: 400, styles: [sheet] });
			const el = flow.next().value;
			document.body.appendChild(el);
			const box = el.querySelector(".box");
			const synthetics = box.querySelectorAll('frag-pseudo[data-pseudo="before"]');
			const read = {
				synthetics: synthetics.length,
				text: synthetics[0]?.textContent,
				color: synthetics[0] && getComputedStyle(synthetics[0]).color,
				native: getComputedStyle(box, "::before").content,
			};
			el.remove();
			flow.destroy();
			return read;
		});
		expect(result).toEqual({ synthetics: 1, text: "N", color: "rgb(0, 128, 0)", native: "none" });
	});

	test("keeps an inline's pseudos when its paragraph splits around it", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/index.js");
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(`
				p { margin: 0; font: 20px/20px monospace; orphans: 1; widows: 1; }
				p::before { content: "[P"; }
				p::after { content: "P]"; }
				a::before { content: "[A"; }
				a::after { content: "A]"; }
			`);
			const template = document.createElement("template");
			template.innerHTML = "<p>one <a>early</a><br>L2<br>L3<br>L4<br>L5 <a>late</a><br>L6</p>";
			const flow = new Fragmenter(template.content, {
				width: 400, height: 60, type: "page", styles: [sheet],
			});
			try {
				return [...flow].map((el) => el.querySelector("p").textContent);
			} finally {
				flow.destroy();
			}
		});
		// The paragraph's own pseudos open its first fragment and close its last.
		expect(result).toEqual(["[Pone [AearlyA]L2L3", "L4L5 [AlateA]L6P]"]);
	});
});

test.describe("quotation marks across pages", () => {
	const Q = "<p>a <q>b<br>c<br>d <q>e</q><br>f</q></p>";
	const BLOCKQUOTE = "blockquote::before { content: open-quote; } blockquote::after { content: close-quote; }";
	for (const { name, css, html, expected } of [
		{ name: "a q", css: "", html: Q, expected: "a “bcd ‘e’f”" },
		{
			name: "a q beside a nested rule that quotes a string",
			css: ".x { &[title=\"t\"]::before { content: \"x\"; } }",
			html: Q,
			expected: "a “bcd ‘e’f”",
		},
		{
			name: "a blockquote with author marks",
			css: BLOCKQUOTE,
			html: "<blockquote><p>a</p><p>b</p><p>c <q>d</q></p></blockquote>",
			expected: "“abc ‘d’”",
		},
	]) {
		test(`opens and closes ${name} once`, async ({ page }) => {
			const pages = await page.evaluate(async ({ css, html }) => {
				const { Fragmenter } = await import("/src/index.js");
				const sheet = new CSSStyleSheet();
				sheet.replaceSync(`p, blockquote { margin: 0; font: 20px/20px serif; orphans: 1; widows: 1; } ${css}`);
				const template = document.createElement("template");
				template.innerHTML = html;
				const flow = new Fragmenter(template.content, { width: 300, height: 40, type: "page", styles: [sheet] });
				const fragments = [...flow];
				document.body.replaceChildren(...fragments);
				return fragments.length;
			}, { css, html });
			expect(pages).toBeGreaterThan(1);
			// Only the accessibility tree has the marks the browser chose.
			const client = await page.context().newCDPSession(page);
			const { nodes } = await client.send("Accessibility.getFullAXTree");
			const text = nodes.filter((node) => node.role?.value === "StaticText").map((node) => node.name.value);
			expect(text.join("")).toBe(expected);
		});
	}
});

test.describe("registry rule injection", () => {
	test("skips invalid rules instead of throwing", async ({ page }) => {
		const count = await page.evaluate(async () => {
			const { insertWrappedRule } = await import("/src/styles/walk-rules.js");
			const sheet = new CSSStyleSheet();
			insertWrappedRule(sheet, "h2) > frag-pseudo {{{ broken", []);
			insertWrappedRule(sheet, "h1 { color: red; }", []);
			return sheet.cssRules.length;
		});
		expect(count).toBe(1);
	});
});
