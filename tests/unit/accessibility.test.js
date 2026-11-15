"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const htmlPath = path.resolve(__dirname, "../../frontend/index.html");
const cssPath = path.resolve(__dirname, "../../frontend/style.css");
const html = fs.readFileSync(htmlPath, "utf8");
const css = fs.readFileSync(cssPath, "utf8");

test("Accessibility: critical controls have aria-label and accessible names", () => {
	const dom = new JSDOM(html);
	const doc = dom.window.document;

	// Send button
	const sendBtn = doc.getElementById("sendBtn");
	assert.ok(sendBtn, "sendBtn should exist");
	assert.ok(
		sendBtn.getAttribute("aria-label"),
		"sendBtn must have aria-label",
	);

	// Stop button
	const stopBtn = doc.getElementById("stopBtn");
	assert.ok(stopBtn, "stopBtn should exist");
	assert.equal(
		stopBtn.getAttribute("aria-label"),
		"Stop generating response",
		"stopBtn must have descriptive aria-label",
	);

	// Attach control
	const attachLabel = doc.querySelector('label[for="fileInput"]');
	assert.ok(attachLabel, "Attach label should exist");
	assert.ok(
		attachLabel.getAttribute("aria-label"),
		"Attach control must have aria-label",
	);
	assert.equal(
		attachLabel.getAttribute("tabindex"),
		"0",
		"Attach control must be keyboard focusable",
	);

	// Quick add task button
	const quickAddTaskBtn = doc.getElementById("quickAddTaskBtn");
	assert.ok(quickAddTaskBtn, "quickAddTaskBtn should exist");
	assert.ok(
		quickAddTaskBtn.getAttribute("aria-label"),
		"quickAddTaskBtn must have aria-label",
	);

	// Modal close buttons
	const closeSettingsBtn = doc.getElementById("closeSettingsBtn");
	assert.ok(
		closeSettingsBtn?.getAttribute("aria-label"),
		"Settings close button must have aria-label",
	);
	const closeDocBtn = doc.getElementById("closeDocBtn");
	assert.ok(
		closeDocBtn?.getAttribute("aria-label"),
		"Doc modal close button must have aria-label",
	);
});

test("Accessibility: chat message container has aria-live='polite'", () => {
	const dom = new JSDOM(html);
	const chatMessages = dom.window.document.getElementById("chatMessages");
	assert.ok(chatMessages, "#chatMessages container should exist");
	assert.equal(
		chatMessages.getAttribute("aria-live"),
		"polite",
		"#chatMessages must announce updates with aria-live='polite'",
	);
	assert.equal(
		chatMessages.getAttribute("role"),
		"log",
		"#chatMessages should have role='log'",
	);
});

test("Accessibility: CSS contains visible focus styling for keyboard navigation", () => {
	assert.match(
		css,
		/:focus-visible/,
		"CSS must define :focus-visible rules for keyboard navigation",
	);
	assert.match(
		css,
		/outline:\s*2px solid/i,
		"CSS focus-visible must provide clear outline styling",
	);
});

test("Accessibility: interactive elements in index.html all possess accessible names", () => {
	const dom = new JSDOM(html);
	const doc = dom.window.document;
	const interactive = doc.querySelectorAll(
		"button, a, input, select, textarea, [tabindex='0']",
	);

	interactive.forEach((el) => {
		const aria =
			el.getAttribute("aria-label") || el.getAttribute("aria-labelledby");
		const text = el.textContent.trim();
		const hasLabel = el.id && doc.querySelector(`label[for="${el.id}"]`);
		const parentLabel = el.closest("label");
		const name =
			aria ||
			text ||
			el.getAttribute("placeholder") ||
			el.getAttribute("value") ||
			hasLabel ||
			parentLabel;

		assert.ok(
			name,
			`Interactive element <${el.tagName.toLowerCase()} id="${el.id}" class="${el.className}"> missing accessible name`,
		);
	});
});
