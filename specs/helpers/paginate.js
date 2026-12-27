/**
 * Paginate a document using @page rules.
 *
 * Moves all body content into a Fragmenter, renders each
 * page into a <page-container> element, and appends them to the body.
 */
import { Fragmenter, PageResolver } from "../../src/index.js";
import { ContentParser } from "../../debug/content-parser.js";
import { FrameMeasurer } from "../../src/measurement/frame-measurer.js";
import "../../src/components/fragment-container.js";
import "./page-container.js";

export async function paginate() {
	const resolver = PageResolver.fromDocument();
	if (resolver.pageRules.length === 0) return null;

	const frag = document.createDocumentFragment();
	while (document.body.firstChild) {
		frag.appendChild(document.body.firstChild);
	}

	const styles = ContentParser.collectDocumentStyles();
	const isFramed = document.documentElement.dataset.specMeasurer === "frame";
	const layout = new Fragmenter(frag, { resolver, styles, ...(isFramed && { measurer: FrameMeasurer }) });
	await layout.preload();
	const flow = isFramed ? layout : layout.flow();

	let pageNumber = 0;
	for await (const frag of flow) {
		const page = document.createElement("page-container");
		page.className = "spec-page";
		page.dataset.pageIndex = pageNumber++;
		page.appendChild(frag);
		document.body.appendChild(page);
	}

	document.documentElement.dataset.pageCount = String(pageNumber);

	return flow;
}
