import { test, expect } from "../browser-fixture.js";

test.describe("beforeChildren", () => {
	test("collects multiple beforeChildren descriptors and defaults omitted constraintSpace", async ({ page }) => {
		const result = await page.evaluate(async () => {
			const { Fragmenter } = await import("/src/fragmentation/fragmenter.js");
			const { LayoutHandler } = await import("/src/handlers/handler.js");
			const { ElementLayoutNode } = await import("/src/layout/element-layout-node.js");

			const host = document.createElement("div");
			host.style.cssText = "position:absolute;left:-9999px;width:300px";
			host.innerHTML = "<div id=\"a\" style=\"height:20px\">A</div><div id=\"b\" style=\"height:25px\">B</div>";
			document.body.appendChild(host);
			const nodeA = new ElementLayoutNode(host.querySelector("#a"));
			const nodeB = new ElementLayoutNode(host.querySelector("#b"));

			const makeHandler = (child) =>
				class extends LayoutHandler {
					beforeChildren({ node }) {
						if (node.element?.tagName !== "SLOT") return null;
						return { child, isRepeated: true };
					}
				};

			const template = document.createElement("template");
			template.innerHTML = "<div style=\"height:40px\">Main</div>";
			const flow = new Fragmenter(template.content, {
				width: 300,
				height: 200,
				handlers: [makeHandler(nodeA), makeHandler(nodeB)],
			});
			try {
				const [el] = [...flow];
				const ids = [...el.querySelectorAll("[id]")].map((n) => n.id);
				return { ids, height: flow.fragments[0].blockSize };
			} finally {
				flow.destroy();
				host.remove();
			}
		});
		expect(result).toEqual({ ids: ["a", "b"], height: 85 });
	});
});
