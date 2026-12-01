"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

test("conversations.js groups and filters conversations cleanly", async () => {
	const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", {
		url: "http://localhost/",
	});
	globalThis.window = dom.window;
	globalThis.document = dom.window.document;
	globalThis.localStorage = dom.window.localStorage;

	const { groupConversationsByDate, filterConversations } = await import(
		`../../frontend/js/conversations.js?t=${Date.now()}`
	);

	const now = new Date("2026-12-01T12:00:00Z");
	const sample = [
		{ id: "c1", title: "Pinned Strategy", isPinned: 1, updatedAt: "2026-11-10T10:00:00Z" },
		{ id: "c2", title: "Morning Briefing", isPinned: 0, updatedAt: "2026-12-01T08:00:00Z" },
		{ id: "c3", title: "Yesterday Notes", isPinned: 0, updatedAt: "2026-11-30T14:00:00Z" },
		{ id: "c4", title: "Last Week Sprint", isPinned: 0, updatedAt: "2026-11-26T09:00:00Z" },
		{ id: "c5", title: "October Archive", isPinned: 0, updatedAt: "2026-10-15T09:00:00Z" },
	];

	const groups = groupConversationsByDate(sample, now);
	assert.deepEqual(
		groups.map((g) => g.label),
		["Pinned", "Today", "Yesterday", "Previous 7 Days", "Older"],
	);
	assert.equal(groups[0].items[0].id, "c1");
	assert.equal(groups[1].items[0].id, "c2");
	assert.equal(groups[2].items[0].id, "c3");
	assert.equal(groups[3].items[0].id, "c4");
	assert.equal(groups[4].items[0].id, "c5");

	const filtered = filterConversations(sample, "sprint");
	assert.equal(filtered.length, 1);
	assert.equal(filtered[0].id, "c4");
});

test("chat.js renders message actions, error retry button, timestamps, and follow-up suggestions", async () => {
	const dom = new JSDOM(`
		<!DOCTYPE html>
		<html>
			<body>
				<div id="assistantHero"></div>
				<div id="chatThreadContainer" hidden>
					<div id="chatMessages"></div>
				</div>
				<div id="followUpBar" hidden></div>
				<textarea id="userInput"></textarea>
			</body>
		</html>
	`, { url: "http://localhost/" });
	globalThis.window = dom.window;
	globalThis.document = dom.window.document;
	globalThis.localStorage = dom.window.localStorage;

	const { marked } = require("marked");
	const createDOMPurify = require("dompurify");
	globalThis.marked = marked;
	globalThis.DOMPurify = createDOMPurify(dom.window);

	const { addMessage, updateMessage, renderFollowUpSuggestions } = await import(
		`../../frontend/js/chat.js?t=${Date.now()}`
	);

	const userMsg = addMessage("Hello Lavoro", "user", {
		createdAt: "2026-12-01T08:30:00Z",
	});
	assert.ok(userMsg.querySelector(".msg-timestamp"));
	const editBtn = userMsg.querySelector('button[aria-label="Edit and resend message"]');
	assert.ok(editBtn, "User message should have Edit action button");

	const assistantMsg = addMessage("", "assistant", { streaming: true });
	updateMessage(assistantMsg, "## Summary\nAll tasks on track.", "gemini-3-flash-preview", {
		isError: false,
	});
	assistantMsg.classList.remove("streaming");
	updateMessage(assistantMsg, "## Summary\nAll tasks on track.", "gemini-3-flash-preview", {
		isError: false,
	});

	assert.ok(assistantMsg.querySelector('button[aria-label="Copy response"]'));
	assert.ok(assistantMsg.querySelector('button[aria-label="Regenerate response"]'));
	assert.ok(assistantMsg.querySelector('button[aria-label="Mark response helpful"]'));
	assert.ok(assistantMsg.querySelector('button[aria-label="Mark response unhelpful"]'));

	const errMsg = addMessage("Request failed", "assistant", { isError: true });
	assert.ok(
		errMsg.querySelector('button[aria-label="Retry failed request"]'),
		"Error message should expose a Retry action button",
	);

	let selectedFollowUp = null;
	renderFollowUpSuggestions("assistant", (prompt) => {
		selectedFollowUp = prompt;
	});
	const bar = dom.window.document.getElementById("followUpBar");
	assert.equal(bar.hidden, false);
	const chips = bar.querySelectorAll(".followup-chip");
	assert.ok(chips.length >= 2);
	chips[0].click();
	assert.equal(bar.hidden, true);
	assert.ok(selectedFollowUp);
});
