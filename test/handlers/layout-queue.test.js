import { test, expect } from "../browser-fixture.js";

test("nested items finish before the next sibling is offered", async ({ page }) => {
	const result = await page.evaluate(async () => {
		const { Fragmenter, LayoutHandler, REMOVED } = await import("/src/index.js");
		const events = [];
		class Trace extends LayoutHandler {
			*layoutNode({ node, layout }) {
				const id = node.element?.id;
				if (!id) return;
				events.push(id);
				if (id === "remove") return REMOVED;
				if (id !== "table") return;
				const result = yield layout();
				events.push("table done");
				return result;
			}
		}
		const template = document.createElement("template");
		template.innerHTML = `<div style="display:grid;grid-template-columns:2fr 1fr">
			<div id="flex" style="display:flex">
				<table id="table"><tr>
					<td id="grid" style="padding:0"><div style="display:grid;grid-template-columns:1fr 1fr">
						<div id="a">a</div><div id="remove">b</div>
					</div></td>
					<td id="c">c</td>
				</tr></table>
				<div id="d">d</div>
			</div>
			<div id="e">e</div>
		</div>`;
		const flow = new Fragmenter(template.content, { width: 360, height: 200, handlers: [Trace] });
		const pages = [...flow].map((el) => el.textContent.replace(/\s/g, ""));
		flow.destroy();
		return { events, pages };
	});
	expect(result).toEqual({
		events: ["flex", "table", "grid", "a", "remove", "c", "table done", "d", "e"],
		pages: ["acde"],
	});
});
