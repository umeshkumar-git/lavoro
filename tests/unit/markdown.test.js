const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

test("renderMessageContent GFM tables, XSS sanitization, and plain-text user rendering", async () => {
	const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>");
	globalThis.window = dom.window;
	globalThis.document = dom.window.document;
	globalThis.navigator = dom.window.navigator;

	// Load marked and DOMPurify into the DOM environment
	const { marked } = require("marked");
	const createDOMPurify = require("dompurify");
	const DOMPurify = createDOMPurify(dom.window);

	globalThis.marked = marked;
	globalThis.DOMPurify = DOMPurify;

	const { renderMessageContent } = await import(
		`../../frontend/js/chat.js?t=${Date.now()}`
	);

	// 1. GFM tables become a <table> wrapped in responsive .table-scroll-wrap
	const tableMarkdown = `
Here is your daily schedule:

| Time | Activity | Focus |
| :--- | :--- | :--- |
| 09:00 AM | Standup | Alignment |
| 10:00 AM | Deep Work | Core Feature |
`;
	const assistantNode = renderMessageContent(tableMarkdown, "assistant");
	assert.equal(assistantNode.className, "message-content");

	const table = assistantNode.querySelector("table");
	assert.ok(
		table,
		"Assistant message should render a <table> element for GFM table syntax",
	);
	assert.equal(table.querySelectorAll("th").length, 3);
	assert.equal(table.querySelectorAll("tbody tr").length, 2);

	const scrollWrap = assistantNode.querySelector(".table-scroll-wrap");
	assert.ok(
		scrollWrap,
		"Table should be enclosed in a responsive .table-scroll-wrap container",
	);
	assert.equal(scrollWrap.querySelector("table"), table);

	// 2. <script> tags and onerror attributes are stripped by DOMPurify
	const xssMarkdown = `
Malicious payload:
<script>alert("hacked")</script>
<img src="nonexistent.jpg" onerror="alert('xss')" />
<a href="javascript:alert(1)">Click me</a>
`;
	const sanitizedNode = renderMessageContent(xssMarkdown, "assistant");
	assert.equal(
		sanitizedNode.querySelector("script"),
		null,
		"<script> tags must be completely stripped",
	);

	const img = sanitizedNode.querySelector("img");
	if (img) {
		assert.equal(
			img.getAttribute("onerror"),
			null,
			"onerror attributes must be stripped from images",
		);
	}

	const link = sanitizedNode.querySelector("a");
	if (link) {
		assert.notEqual(
			link.getAttribute("href"),
			"javascript:alert(1)",
			"javascript: URIs must be stripped",
		);
	}

	// 3. User messages are never parsed as markdown (strict textContent)
	const userMarkdown = `## Important Header\n| col1 | col2 |\n|---|---|\n| a | b |`;
	const userNode = renderMessageContent(userMarkdown, "user");
	assert.equal(userNode.className, "message-content");
	assert.equal(
		userNode.querySelector("h2"),
		null,
		"User messages must not parse ## headings into <h2> tags",
	);
	assert.equal(
		userNode.querySelector("table"),
		null,
		"User messages must not parse GFM tables into <table> tags",
	);
	assert.equal(
		userNode.textContent,
		userMarkdown,
		"User messages must render raw text via textContent",
	);
});
