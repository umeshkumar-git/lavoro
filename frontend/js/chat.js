/**
 * Lavoro — Chat Controller, SSE Streaming & Markdown Renderer
 * Manages conversational state, multi-mode LLM streaming,
 * tool execution pills, and XSS-safe DOM-based markdown rendering.
 */

import { API_URL, SESSION_ID, apiGet, getAccessToken } from "./api.js";
import { getUserProfile } from "./auth.js";
import { plannerData } from "./tasks.js";

const chatState = {
	isSending: false,
	abortController: null,
	attachments: [],
	hasStartedChat: false,
	mode: "assistant",
	modes: {
		assistant: {
			label: "Daily Assistant",
			description: "Executive concierge for scheduling and priorities.",
		},
		briefing: {
			label: "Morning Briefing",
			description: "Start-of-day overview: weather, calendar, urgent tasks.",
		},
		planner: {
			label: "Day Planner",
			description: "Time-blocked schedule and focus intervals.",
		},
		tasks: {
			label: "Task Prioritization",
			description: "Eisenhower Matrix task breakdown.",
		},
		email: {
			label: "Email Triage",
			description: "Summarize inbox and draft concise responses.",
		},
		summary: {
			label: "Executive Summary",
			description: "End-of-day retrospective and accomplishments.",
		},
	},
	voiceActive: false,
	recognition: null,
};

export function getChatState() {
	return chatState;
}

function el(tag, cls, text, children) {
	const node = document.createElement(tag);
	if (cls) node.className = cls;
	if (text !== undefined && text !== null) node.textContent = text;
	if (children) {
		for (const c of children) {
			if (c)
				node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
		}
	}
	return node;
}

function btn(cls, text, title, onclick, ariaLabel) {
	const b = el("button", cls, text);
	b.type = "button";
	if (title) b.title = title;
	const label =
		ariaLabel ||
		title ||
		(typeof text === "string" && text !== "✕" ? text : null);
	if (label) b.setAttribute("aria-label", label);
	if (onclick) b.onclick = onclick;
	return b;
}

export function renderMessageContent(content, role = "assistant") {
	const div = document.createElement("div");
	div.className = "message-content";

	// Only render markdown for assistant messages. Render user messages as plain text with textContent.
	if (role === "user") {
		div.textContent = content || "";
		return div;
	}

	const raw = String(content || "");
	if (!raw.trim()) return div;

	const markedLib =
		globalThis.marked || (typeof window !== "undefined" ? window.marked : null);
	const purifyLib =
		globalThis.DOMPurify || (typeof window !== "undefined" ? window.DOMPurify : null);

	if (markedLib?.parse && purifyLib?.sanitize) {
		const parsed = markedLib.parse(raw, { gfm: true, breaks: true });
		div.innerHTML = purifyLib.sanitize(parsed);
	} else if (markedLib?.parse) {
		div.innerHTML = markedLib.parse(raw, { gfm: true, breaks: true });
	} else {
		div.textContent = raw;
	}

	// Wrap tables in responsive horizontal scroll wrapper if not already wrapped
	const tables = div.querySelectorAll("table");
	tables.forEach((tbl) => {
		if (!tbl.parentElement?.classList?.contains("table-scroll-wrap")) {
			const wrap = document.createElement("div");
			wrap.className = "table-scroll-wrap";
			tbl.parentNode.insertBefore(wrap, tbl);
			wrap.appendChild(tbl);
		}
	});

	// Attach copy buttons to pre/code blocks
	const preBlocks = div.querySelectorAll("pre");
	preBlocks.forEach((pre) => {
		const copyButton = btn("code-copy-btn", "Copy", "Copy code", async () => {
			try {
				const code = pre.querySelector("code")?.textContent || pre.textContent;
				await navigator.clipboard.writeText(code);
				copyButton.textContent = "Copied!";
				setTimeout(() => {
					copyButton.textContent = "Copy";
				}, 1500);
			} catch {
				/* ignore */
			}
		});
		pre.appendChild(copyButton);
	});

	return div;
}

export const renderMarkdownToFragment = (md) => renderMessageContent(md, "assistant");

export function scrollChatToBottom() {
	const chat = document.getElementById("chatMessages");
	if (chat) chat.scrollTop = chat.scrollHeight;
}

export function autoGrowTextarea() {
	const input = document.getElementById("userInput");
	if (!input) return;
	input.style.height = "auto";
	input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
}

function renderThinking() {
	return el("div", "ai-thinking", null, [
		el("div", "thinking-dots", null, [el("span"), el("span"), el("span")]),
		el("em", null, "Lavoro is thinking..."),
	]);
}

function formatToolExecutionMessage(toolName, rawMessage) {
	const map = {
		createTask: "Task created in your workspace",
		addReminder: "Reminder scheduled",
		createDailyPlan: "Daily time-block plan created",
		searchProject: "Workspace search completed",
		queryDocuments: "Knowledge base indexed documents retrieved",
	};
	return map[toolName] || rawMessage || "Action completed";
}

function buildAssistantContext() {
	return {
		weather: plannerData.weatherSummary,
		calendarEvents: plannerData.calendarEvents,
		importantEmails: (plannerData.emails || []).filter((e) => e.unread),
		tasks: plannerData.tasks,
		reminders: plannerData.reminders,
		profile: getUserProfile(),
	};
}

export function addMessage(content, role, options = {}) {
	const messages = document.getElementById("chatMessages");
	if (!messages) return null;
	const isUser = role === "user";
	const bubble = isUser
		? el("div", "message-bubble", null, [renderMessageContent(content || "", "user")])
		: el("div", "message-bubble", null, [
				el("div", "message-meta", null, [
					el("span", "assistant-mark-small"),
					el("strong", null, "Lavoro"),
					el("span", "model-tag", options.model || "assistant"),
				]),
				el("div", "tool-activity-tray"),
				options.streaming
					? el("div", "message-content", null, [renderThinking()])
					: renderMessageContent(content || "", "assistant"),
			]);

	const article = el(
		"article",
		`message ${role}${options.streaming ? " streaming" : ""}`,
		null,
		[bubble],
	);
	article.dataset.raw = content || "";
	messages.appendChild(article);
	scrollChatToBottom();
	return article;
}

export function updateMessage(message, content, model) {
	updateMessageWithTools(message, null, content, model);
}

export function updateMessageWithTools(message, toolItems = null, content, model) {
	if (!message) return;
	message.dataset.raw = content || "";
	const meta = message.querySelector(".message-meta .model-tag");
	const tray = message.querySelector(".tool-activity-tray");
	const contentDiv = message.querySelector(".message-content");

	if (meta && model) meta.textContent = model;
	if (tray && toolItems) {
		tray.replaceChildren(
			...toolItems.map((item) =>
				el("div", "tool-activity-pill completed", null, [
					el("span", "tool-icon", "✓"),
					el("span", null, item),
				]),
			),
		);
	}
	if (contentDiv) {
		if (content) {
			const rendered = renderMessageContent(content, "assistant");
			contentDiv.replaceWith(rendered);
		} else {
			contentDiv.replaceChildren(renderThinking());
		}
	}
	scrollChatToBottom();
}

export function setSendingState(isSending) {
	chatState.isSending = isSending;
	const sendBtn = document.getElementById("sendBtn");
	const stopBtn = document.getElementById("stopBtn");
	const input = document.getElementById("userInput");
	if (sendBtn) sendBtn.hidden = isSending;
	if (stopBtn) stopBtn.hidden = !isSending;
	if (input) input.disabled = isSending;
}

export function stopStreaming() {
	if (chatState.abortController) {
		chatState.abortController.abort();
		chatState.abortController = null;
	}
	setSendingState(false);
}

export function resetChatSession() {
	stopStreaming();
	const messages = document.getElementById("chatMessages");
	if (messages) messages.replaceChildren();
	chatState.hasStartedChat = false;
	const hero = document.getElementById("assistantHero");
	if (hero) hero.hidden = false;
	const thread = document.getElementById("chatThreadContainer");
	if (thread) thread.hidden = true;
	const emptyState = document.getElementById("assistantEmptyState");
	if (emptyState) emptyState.hidden = false;
	const input = document.getElementById("userInput");
	if (input) {
		input.value = "";
		autoGrowTextarea();
		input.focus();
	}
}

export async function sendMessage(promptOverride, callbacks = {}) {
	const input = document.getElementById("userInput");
	const prompt = promptOverride || input?.value?.trim();
	if (!prompt || chatState.isSending) return;

	if (input && !promptOverride) {
		input.value = "";
		autoGrowTextarea();
	}
	const hero = document.getElementById("assistantHero");
	if (hero) hero.hidden = true;
	const thread = document.getElementById("chatThreadContainer");
	if (thread) thread.hidden = false;
	const emptyState = document.getElementById("assistantEmptyState");
	if (emptyState) emptyState.hidden = true;
	chatState.hasStartedChat = true;

	addMessage(prompt, "user");
	const assistantMessage = addMessage("", "assistant", {
		streaming: true,
		model: "gemini-3-flash-preview",
	});
	setSendingState(true);
	chatState.abortController = new AbortController();

	try {
		const headers = {
			"Content-Type": "application/json",
			"X-Session-Id": SESSION_ID,
		};
		const token = getAccessToken();
		if (token) headers.Authorization = `Bearer ${token}`;

		const res = await fetch(`${API_URL}/api/chat/stream`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				message: prompt,
				mode: chatState.mode,
				attachments: chatState.attachments,
				includeProject:
					document.getElementById("includeProject")?.checked || false,
				assistantContext: buildAssistantContext(),
			}),
			signal: chatState.abortController.signal,
		});

		if (!res.ok || !res.body) throw new Error("Streaming connection failed.");
		await readServerStream(res.body, assistantMessage, callbacks);
		chatState.attachments = [];
		renderAttachmentTray();
		callbacks.onStreamCompleted?.();
	} catch (err) {
		updateMessage(
			assistantMessage,
			err?.name === "AbortError"
				? "Response generation stopped."
				: "I encountered an issue processing that request.",
		);
	} finally {
		assistantMessage?.classList.remove("streaming");
		setSendingState(false);
		chatState.abortController = null;
		if (input) {
			input.disabled = false;
			input.focus();
		}
	}
}

async function readServerStream(body, messageElement, callbacks = {}) {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let fullText = "";
	const toolItems = [];
	const contentDiv = messageElement.querySelector(".message-content");

	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		const events = buffer.split("\n\n");
		buffer = events.pop() || "";

		for (const event of events) {
			const lines = event.split("\n");
			let eventType = "token";
			let dataStr = "";

			for (const line of lines) {
				if (line.startsWith("event:")) {
					eventType = line.slice(6).trim();
				} else if (line.startsWith("data:")) {
					dataStr = line.replace(/^data:\s?/, "").trim();
				}
			}

			if (!dataStr) continue;
			let payload;
			try {
				payload = JSON.parse(dataStr);
			} catch {
				continue;
			}

			if (eventType === "tool" || payload.type === "tool") {
				const humanMsg = formatToolExecutionMessage(
					payload.tool,
					payload.message,
				);
				toolItems.push(humanMsg);
				const tray = messageElement.querySelector(".tool-activity-tray");
				if (tray) {
					tray.replaceChildren(
						...toolItems.map((item) =>
							el("div", "tool-activity-pill completed", null, [
								el("span", "tool-icon", "✓"),
								el("span", null, item),
							]),
						),
					);
				}
				callbacks.onToolExecuted?.(payload.tool);
			} else if (
				eventType === "token" ||
				payload.type === "token" ||
				payload.type === "chunk"
			) {
				const chunk = payload.text || payload.token || "";
				fullText += chunk;
				// Render tokens as they arrive as plain text without parsing markdown on every token
				if (contentDiv) {
					contentDiv.textContent = fullText;
				}
				scrollChatToBottom();
			} else if (eventType === "error" || payload.type === "error") {
				updateMessage(
					messageElement,
					payload.error || payload.message || "An error occurred with this request.",
				);
			} else if (eventType === "done" || payload.type === "done") {
				messageElement.classList.remove("streaming");
			}
		}
	}

	// Re-render sanitized markdown once the stream completes
	if (fullText.trim()) {
		const rendered = renderMessageContent(fullText, "assistant");
		const currentContent = messageElement.querySelector(".message-content");
		if (currentContent) {
			currentContent.replaceWith(rendered);
		}
	} else if (!toolItems.length) {
		updateMessage(messageElement, "I didn't receive a response. Please try again.");
	}
	messageElement.classList.remove("streaming");
}

export function renderAttachmentTray() {
	const tray = document.getElementById("attachmentTray");
	if (!tray) return;
	tray.replaceChildren();
	tray.hidden = !chatState.attachments.length;

	chatState.attachments.forEach((att, idx) => {
		const removeBtn = btn("chip-remove-btn", "×", null, () => {
			chatState.attachments.splice(idx, 1);
			renderAttachmentTray();
		});
		tray.appendChild(
			el("div", "attachment-chip", null, [
				el("span", null, att.name || "Attachment"),
				removeBtn,
			]),
		);
	});
}

export function handleFileUpload(e) {
	for (const file of Array.from(e.target?.files || [])) {
		const reader = new FileReader();
		reader.onload = (evt) => {
			chatState.attachments.push({
				name: file.name,
				size: file.size,
				type: file.type,
				content: evt.target.result,
			});
			renderAttachmentTray();
		};
		reader.readAsText(file);
	}
}

export function toggleVoiceInput(showToast) {
	const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
	if (!SpeechRec) {
		showToast?.("Speech recognition not supported in this browser.");
		return;
	}
	if (chatState.voiceActive) {
		chatState.recognition?.stop();
		chatState.voiceActive = false;
		document.getElementById("voiceBtn")?.classList.remove("recording");
		return;
	}
	const recognition = new SpeechRec();
	recognition.continuous = false;
	recognition.interimResults = false;
	recognition.onresult = (e) => {
		const input = document.getElementById("userInput");
		if (input) input.value = e.results[0][0].transcript;
	};
	recognition.onend = () => {
		chatState.voiceActive = false;
		document.getElementById("voiceBtn")?.classList.remove("recording");
	};
	chatState.recognition = recognition;
	chatState.voiceActive = true;
	document.getElementById("voiceBtn")?.classList.add("recording");
	recognition.start();
}

export async function loadModes() {
	try {
		const res = await apiGet("/api/ai/modes");
		if (res.modes) chatState.modes = res.modes;
	} catch {
		/* fallback */
	}
	renderModeMenu();
}

export function setMode(modeKey) {
	if (!chatState.modes[modeKey]) return;
	chatState.mode = modeKey;
	const labelEl = document.getElementById("currentModeLabel");
	if (labelEl) labelEl.textContent = chatState.modes[modeKey].label;
	renderModeMenu();
}

export function toggleModeMenu() {
	const menu = document.getElementById("modeMenu");
	if (menu) menu.hidden = !menu.hidden;
}

export function closeModeMenu() {
	const menu = document.getElementById("modeMenu");
	if (menu) menu.hidden = true;
}

export function renderModeMenu() {
	const container =
		document.getElementById("modeMenuOptions") ||
		document.getElementById("modeMenuList");
	if (!container) return;
	container.replaceChildren();

	for (const [key, meta] of Object.entries(chatState.modes)) {
		const isCurrent = key === chatState.mode;
		const item = el("div", `mode-menu-item${isCurrent ? " active" : ""}`, null, [
			el("div", "mode-title", meta.label),
			el("div", "mode-desc", meta.description),
		]);
		item.onclick = () => {
			setMode(key);
			closeModeMenu();
		};
		container.appendChild(item);
	}
}
