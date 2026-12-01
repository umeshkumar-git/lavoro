/**
 * Lavoro — Chat Controller, SSE Streaming & Markdown Renderer
 * Manages conversational state, multi-mode LLM streaming,
 * tool execution pills, and XSS-safe DOM-based markdown rendering.
 */

import { apiFetch, apiGet } from "./api.js";
import { getUserProfile } from "./auth.js";

const PRIMARY_UI_MODES = new Set(["assistant", "research", "knowledge", "code", "tasks"]);

const chatState = {
	isSending: false,
	abortController: null,
	attachments: [],
	hasStartedChat: false,
	activeConversationId: null,
	lastFailedPrompt: null,
	mode: "assistant",
	modes: {
		assistant: {
			label: "AI Assistant",
			description: "General reasoning, real-time Q&A, writing, and analysis.",
		},
		research: {
			label: "Deep Research",
			description: "Multi-query search, source comparison, and structured reports.",
		},
		knowledge: {
			label: "Knowledge Base",
			description: "Query your personal notes and uploaded documents.",
		},
		code: {
			label: "Code Assistant",
			description: "Explain code, debug errors, and review architecture.",
		},
		tasks: {
			label: "Tasks & Notes",
			description: "Optional task or reminder management when requested.",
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
	} else {
		// Never inject unsanitized HTML if DOMPurify is unavailable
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
	const thread = document.getElementById("chatThreadContainer");
	if (thread) thread.scrollTop = thread.scrollHeight;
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
	const profile = getUserProfile();
	const hasProfile =
		profile && (profile.name || profile.role || profile.goal || profile.timezone);
	return hasProfile ? { profile } : {};
}

export function setChatConversationId(conversationId) {
	chatState.activeConversationId = conversationId || null;
}

function formatMessageTime(isoOrDate) {
	const d = isoOrDate ? new Date(isoOrDate) : new Date();
	if (Number.isNaN(d.getTime())) return "";
	return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function findPrecedingUserPrompt(assistantArticle) {
	let prev = assistantArticle?.previousElementSibling;
	while (prev) {
		if (prev.classList?.contains("user") && prev.dataset?.raw) {
			return prev.dataset.raw;
		}
		prev = prev.previousElementSibling;
	}
	return null;
}

export function hideFollowUpSuggestions() {
	const bar = document.getElementById("followUpBar");
	if (bar) {
		bar.hidden = true;
		bar.replaceChildren();
	}
}

export function renderFollowUpSuggestions(mode = "assistant", onSelect) {
	const bar = document.getElementById("followUpBar");
	if (!bar) return;

	const suggestionsByMode = {
		assistant: [
			"Summarize the key points",
			"Go deeper with examples",
			"Compare pros and cons",
		],
		research: [
			"Verify with additional sources",
			"Compare key findings",
			"Summarize takeaways cleanly",
		],
		knowledge: [
			"Search my uploaded notes for related details",
			"Summarize key sections from this document",
		],
		code: [
			"Show test cases for this implementation",
			"Check edge cases and error handling",
		],
		tasks: [
			"Break this into clear action steps",
			"Save these as tasks in my list",
		],
	};

	const prompts = suggestionsByMode[mode] || suggestionsByMode.assistant;
	bar.replaceChildren(
		...prompts.map((text) =>
			btn("followup-chip", text, `Ask: ${text}`, () => {
				hideFollowUpSuggestions();
				onSelect?.(text);
			}),
		),
	);
	bar.hidden = false;
}

function startInlineUserEdit(article, callbacks = {}) {
	const bubble = article.querySelector(".message-bubble");
	const contentEl = article.querySelector(".message-content");
	const actionsEl = article.querySelector(".message-actions");
	if (!bubble || !contentEl || bubble.querySelector(".inline-edit-box")) return;

	const rawText = article.dataset.raw || contentEl.textContent || "";
	contentEl.hidden = true;
	if (actionsEl) actionsEl.hidden = true;

	const textarea = document.createElement("textarea");
	textarea.className = "inline-edit-textarea";
	textarea.value = rawText;
	textarea.rows = 3;
	textarea.setAttribute("aria-label", "Edit your message");

	const cancelBtn = btn("btn-secondary btn-xs", "Cancel", "Cancel edit", () => {
		editWrap.remove();
		contentEl.hidden = false;
		if (actionsEl) actionsEl.hidden = false;
	});

	const resendBtn = btn("btn-primary btn-xs", "Save & Resend", "Save and resend edited message", () => {
		const updated = textarea.value.trim();
		if (!updated) return;
		editWrap.remove();
		contentEl.hidden = false;
		if (actionsEl) actionsEl.hidden = false;
		sendMessage(updated, callbacks);
	});

	const editWrap = el("div", "inline-edit-box", null, [
		textarea,
		el("div", "inline-edit-actions", null, [cancelBtn, resendBtn]),
	]);
	bubble.appendChild(editWrap);
	textarea.focus();
}

function buildMessageActions(role, article, options = {}) {
	const callbacks = options.callbacks || {};
	if (role === "user") {
		const editBtn = btn(
			"msg-action-btn",
			"Edit",
			"Edit and resend message",
			() => startInlineUserEdit(article, callbacks),
			"Edit and resend message",
		);
		return el("div", "message-actions user-actions", null, [editBtn]);
	}

	const copyBtn = btn(
		"msg-action-btn",
		"Copy",
		"Copy response",
		async () => {
			try {
				await navigator.clipboard?.writeText(article.dataset.raw || "");
				copyBtn.textContent = "Copied";
				setTimeout(() => {
					copyBtn.textContent = "Copy";
				}, 1500);
			} catch {
				callbacks.showToast?.("Clipboard unavailable.");
			}
		},
		"Copy response",
	);

	const regenBtn = btn(
		"msg-action-btn",
		"Regenerate",
		"Regenerate response",
		() => {
			const prompt = options.prompt || findPrecedingUserPrompt(article);
			if (prompt && !chatState.isSending) {
				sendMessage(prompt, callbacks);
			}
		},
		"Regenerate response",
	);

	const upBtn = btn(
		"msg-action-btn msg-feedback-btn",
		"👍",
		"Helpful response",
		() => {
			const active = upBtn.getAttribute("aria-pressed") === "true";
			upBtn.setAttribute("aria-pressed", active ? "false" : "true");
			upBtn.classList.toggle("active", !active);
			if (!active) {
				downBtn.setAttribute("aria-pressed", "false");
				downBtn.classList.remove("active");
				callbacks.showToast?.("Thanks for the feedback.");
			}
		},
		"Mark response helpful",
	);
	upBtn.setAttribute("aria-pressed", "false");

	const downBtn = btn(
		"msg-action-btn msg-feedback-btn",
		"👎",
		"Needs improvement",
		() => {
			const active = downBtn.getAttribute("aria-pressed") === "true";
			downBtn.setAttribute("aria-pressed", active ? "false" : "true");
			downBtn.classList.toggle("active", !active);
			if (!active) {
				upBtn.setAttribute("aria-pressed", "false");
				upBtn.classList.remove("active");
				callbacks.showToast?.("Feedback recorded.");
			}
		},
		"Mark response unhelpful",
	);
	downBtn.setAttribute("aria-pressed", "false");

	const buttons = [copyBtn, regenBtn, upBtn, downBtn];
	if (options.isError) {
		const retryBtn = btn(
			"msg-action-btn msg-retry-btn",
			"Retry",
			"Retry failed request",
			() => {
				const retryPrompt =
					options.prompt || chatState.lastFailedPrompt || findPrecedingUserPrompt(article);
				if (retryPrompt && !chatState.isSending) {
					sendMessage(retryPrompt, callbacks);
				}
			},
			"Retry failed request",
		);
		buttons.unshift(retryBtn);
	}

	return el("div", "message-actions", null, buttons);
}

function isSafeCitationUrl(rawUrl) {
	try {
		const parsed = new URL(String(rawUrl || ""));
		return parsed.protocol === "https:" || parsed.protocol === "http:";
	} catch {
		return false;
	}
}

function renderSearchProgress(messageElement, payload = {}) {
	const tray = messageElement?.querySelector(".search-progress-tray");
	if (!tray) return;

	const isSearchError = Boolean(payload.isError || payload.stage === "error");
	const queries = Array.isArray(payload.queries) ? payload.queries : [];
	const box = el(
		"div",
		`search-progress-box${isSearchError ? " error-state" : ""}`,
		null,
		[
			el("div", "search-progress-status", null, [
				el("span", "pill-sparkle", isSearchError ? "⚠️" : "🌐"),
				el("span", null, payload.message || "Searching the web..."),
			]),
			queries.length
				? el(
					"div",
					"search-query-chips",
					null,
					queries.map((q) => el("span", "search-query-chip", q)),
				)
				: null,
		],
	);
	tray.replaceChildren(box);
}

export function renderSourcesPanel(messageElement, citations = []) {
	const tray = messageElement?.querySelector(".sources-tray");
	if (!tray) return;
	const valid = (citations || []).filter((c) => isSafeCitationUrl(c.url));
	if (!valid.length) {
		tray.replaceChildren();
		return;
	}

	const cards = valid.map((c) => {
		const link = el("a", "source-link", c.title || c.domain || c.url);
		link.href = c.url;
		link.target = "_blank";
		link.rel = "noopener noreferrer";

		const dateText = c.publishedAt
			? c.publishedAt
			: c.retrievedAt
				? `Retrieved ${String(c.retrievedAt).slice(0, 10)}`
				: null;

		return el("div", "source-card", null, [
			el("div", "source-card-top", null, [
				el("span", "source-index-badge", `[${c.index}]`),
				el("span", "source-domain", c.siteName || c.domain || ""),
				dateText ? el("span", "source-date", dateText) : null,
			]),
			link,
			c.snippet ? el("p", "source-snippet", c.snippet) : null,
		]);
	});

	const summary = el("summary", "sources-summary", `Sources (${valid.length})`);
	const details = el("details", "sources-panel", null, [
		summary,
		el("div", "sources-grid", null, cards),
	]);
	tray.replaceChildren(details);
}

export function enhanceInlineCitations(container, citations = []) {
	if (!container || !citations?.length) return;
	const byIndex = new Map(
		citations
			.filter((c) => isSafeCitationUrl(c.url))
			.map((c) => [String(c.index), c]),
	);
	if (!byIndex.size) return;

	const walker = document.createTreeWalker(container, 4 /* NodeFilter.SHOW_TEXT */);
	const textNodes = [];
	let current = walker.nextNode();
	while (current) {
		const parentTag = current.parentElement?.tagName;
		if (parentTag !== "CODE" && parentTag !== "PRE" && parentTag !== "A" && parentTag !== "SCRIPT") {
			if (/\[\d+\]/.test(current.nodeValue || "")) {
				textNodes.push(current);
			}
		}
		current = walker.nextNode();
	}

	for (const node of textNodes) {
		const text = node.nodeValue || "";
		const regex = /\[(\d+)\]/g;
		let lastIdx = 0;
		let match;
		const frag = document.createDocumentFragment();
		let replaced = false;

		while ((match = regex.exec(text)) !== null) {
			const citation = byIndex.get(match[1]);
			if (!citation) continue;
			replaced = true;
			if (match.index > lastIdx) {
				frag.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
			}
			const a = document.createElement("a");
			a.className = "inline-citation-pill";
			a.href = citation.url;
			a.target = "_blank";
			a.rel = "noopener noreferrer";
			a.title = `${citation.title} (${citation.domain})`;
			a.textContent = `[${match[1]}]`;
			frag.appendChild(a);
			lastIdx = regex.lastIndex;
		}

		if (replaced) {
			if (lastIdx < text.length) {
				frag.appendChild(document.createTextNode(text.slice(lastIdx)));
			}
			node.parentNode?.replaceChild(frag, node);
		}
	}
}

export function addMessage(content, role, options = {}) {
	const messages = document.getElementById("chatMessages");
	if (!messages) return null;
	const isUser = role === "user";
	const timeLabel = formatMessageTime(options.createdAt);

	const article = el(
		"article",
		`message ${role}${options.streaming ? " streaming" : ""}${options.isError ? " error-state" : ""}`,
	);
	article.dataset.raw = content || "";

	const bubble = isUser
		? el("div", "message-bubble", null, [
			renderMessageContent(content || "", "user"),
			el("div", "user-msg-footer", null, [
				timeLabel ? el("span", "msg-timestamp", timeLabel) : null,
				buildMessageActions("user", article, options),
			]),
		])
		: el("div", "message-bubble", null, [
			el("div", "message-meta", null, [
				el("span", "assistant-mark-small"),
				el("strong", null, "Lavoro"),
				el("span", "model-tag", options.model || "assistant"),
				timeLabel ? el("span", "msg-timestamp", timeLabel) : null,
			]),
			el("div", "search-progress-tray"),
			el("div", "tool-activity-tray"),
			options.streaming
				? el("div", "message-content", null, [renderThinking()])
				: renderMessageContent(content || "", "assistant"),
			el("div", "sources-tray"),
			options.streaming ? null : buildMessageActions("assistant", article, options),
		]);

	article.appendChild(bubble);

	if (!isUser && !options.streaming && options.citations?.length) {
		const contentNode = article.querySelector(".message-content");
		enhanceInlineCitations(contentNode, options.citations);
		renderSourcesPanel(article, options.citations);
	}

	messages.appendChild(article);
	scrollChatToBottom();
	return article;
}

export function updateMessage(message, content, model, options = {}) {
	updateMessageWithTools(message, null, content, model, options);
}

export function updateMessageWithTools(message, toolItems = null, content, model, options = {}) {
	if (!message) return;
	message.dataset.raw = content || "";
	if (options.isError) message.classList.add("error-state");
	else message.classList.remove("error-state");

	const meta = message.querySelector(".message-meta .model-tag");
	const tray = message.querySelector(".tool-activity-tray");
	const contentDiv = message.querySelector(".message-content");
	const bubble = message.querySelector(".message-bubble");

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
	if (bubble && !message.classList.contains("streaming")) {
		const existingActions = bubble.querySelector(".message-actions");
		const freshActions = buildMessageActions("assistant", message, options);
		if (existingActions) existingActions.replaceWith(freshActions);
		else bubble.appendChild(freshActions);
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

function setChatStartedUI(started) {
	chatState.hasStartedChat = Boolean(started);
	const hero = document.getElementById("assistantHero");
	if (hero) hero.hidden = Boolean(started);
	const quickActions = document.getElementById("quickActionsBar");
	if (quickActions) quickActions.hidden = Boolean(started);
	const thread = document.getElementById("chatThreadContainer");
	if (thread) thread.hidden = !started;
	const emptyState = document.getElementById("assistantEmptyState");
	if (emptyState) emptyState.hidden = Boolean(started);
}

export function resetChatSession(options = {}) {
	stopStreaming();
	hideFollowUpSuggestions();
	if (!options.keepConversationId) {
		chatState.activeConversationId = null;
	}
	chatState.lastFailedPrompt = null;
	const messages = document.getElementById("chatMessages");
	if (messages) messages.replaceChildren();
	setChatStartedUI(false);
	const input = document.getElementById("userInput");
	if (input) {
		input.value = "";
		autoGrowTextarea();
		input.focus();
	}
}

export function renderConversationHistory(messages = [], conversationId = null, callbacks = {}) {
	stopStreaming();
	hideFollowUpSuggestions();
	chatState.activeConversationId = conversationId || null;
	const list = document.getElementById("chatMessages");
	if (!list) return;
	list.replaceChildren();

	if (!messages.length) {
		setChatStartedUI(false);
		return;
	}

	setChatStartedUI(true);

	for (const msg of messages) {
		addMessage(msg.content, msg.role, {
			createdAt: msg.createdAt,
			model: msg.metadata?.model || msg.mode || "assistant",
			citations: msg.metadata?.citations || [],
			callbacks,
		});
	}
	scrollChatToBottom();
}

export async function sendMessage(promptOverride, callbacks = {}) {
	const input = document.getElementById("userInput");
	const prompt = promptOverride || input?.value?.trim();
	if (!prompt || chatState.isSending) return;

	if (input && !promptOverride) {
		input.value = "";
		autoGrowTextarea();
	}
	hideFollowUpSuggestions();
	setChatStartedUI(true);
	chatState.lastFailedPrompt = null;

	addMessage(prompt, "user", { callbacks });
	const assistantMessage = addMessage("", "assistant", {
		streaming: true,
		model: "Lavoro AI",
		callbacks,
	});
	setSendingState(true);
	chatState.abortController = new AbortController();

	try {
		const requestPayload = {
			message: prompt,
			mode: chatState.mode,
			attachments: chatState.attachments,
			includeProject:
				document.getElementById("includeProject")?.checked || false,
			assistantContext: buildAssistantContext(),
		};
		if (document.getElementById("webSearchToggle")?.checked) {
			requestPayload.webSearch = true;
		}
		if (chatState.activeConversationId) {
			requestPayload.conversationId = chatState.activeConversationId;
		}

		const res = await apiFetch("/api/chat/stream", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Accept: "text/event-stream",
			},
			body: JSON.stringify(requestPayload),
			signal: chatState.abortController.signal,
		});

		if (!res.ok || !res.body) {
			let errorMessage = `Streaming connection failed (HTTP ${res.status}).`;
			try {
				const errBody = await res.json();
				if (errBody?.message || errBody?.error) {
					errorMessage = errBody.message || errBody.error;
				}
			} catch {
				/* non-JSON error body */
			}
			// Never silently recover across 403 ownership denial; only clear genuinely missing local conversation ID
			if (
				res.status === 404 &&
				chatState.activeConversationId &&
				/conversation not found/i.test(errorMessage)
			) {
				chatState.activeConversationId = null;
				if (typeof localStorage !== "undefined") {
					localStorage.removeItem("lavoro-active-conversation-id");
				}
				errorMessage =
					"Your previous conversation no longer exists. Click Retry to start a new thread.";
			}
			const reqErr = new Error(errorMessage);
			reqErr.statusCode = res.status;
			throw reqErr;
		}
		await readServerStream(res.body, assistantMessage, {
			...callbacks,
			prompt,
		});
		chatState.attachments = [];
		renderAttachmentTray();
		callbacks.onStreamCompleted?.();
	} catch (err) {
		const isAborted = err?.name === "AbortError";
		if (!isAborted) chatState.lastFailedPrompt = prompt;
		assistantMessage?.classList.remove("streaming");
		updateMessage(
			assistantMessage,
			isAborted
				? "Response generation stopped."
				: err?.message || "I encountered an issue processing that request.",
			null,
			{ isError: !isAborted, prompt, callbacks },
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
	let latestCitations = [];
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

			if (eventType === "conversation" && payload.conversationId) {
				chatState.activeConversationId = payload.conversationId;
				callbacks.onConversationBound?.(payload.conversationId);
			} else if (eventType === "search" || payload.type === "search") {
				renderSearchProgress(messageElement, payload);
				if (Array.isArray(payload.sources) && payload.sources.length) {
					latestCitations = payload.sources;
					renderSourcesPanel(messageElement, latestCitations);
				}
			} else if (eventType === "tool" || payload.type === "tool") {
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
				if (payload.model) {
					const modelTag = messageElement.querySelector(".message-meta .model-tag");
					if (modelTag) modelTag.textContent = payload.model;
				}
				const chunk = payload.text || payload.token || "";
				fullText += chunk;
				// Render tokens as they arrive as plain text without parsing markdown on every token
				if (contentDiv) {
					contentDiv.textContent = fullText;
				}
				scrollChatToBottom();
			} else if (eventType === "error" || payload.type === "error") {
				chatState.lastFailedPrompt = callbacks.prompt || null;
				messageElement.classList.remove("streaming");
				updateMessage(
					messageElement,
					payload.error || payload.message || "An error occurred with this request.",
					null,
					{ isError: true, prompt: callbacks.prompt, callbacks },
				);
			} else if (eventType === "done" || payload.type === "done") {
				if (payload.model) {
					const modelTag = messageElement.querySelector(".message-meta .model-tag");
					if (modelTag) modelTag.textContent = payload.model;
				}
				if (Array.isArray(payload.citations) && payload.citations.length) {
					latestCitations = payload.citations;
				}
				messageElement.classList.remove("streaming");
			}
		}
	}

	// Re-render sanitized markdown once the stream completes
	messageElement.classList.remove("streaming");
	if (fullText.trim()) {
		messageElement.dataset.raw = fullText;
		const rendered = renderMessageContent(fullText, "assistant");
		enhanceInlineCitations(rendered, latestCitations);
		const currentContent = messageElement.querySelector(".message-content");
		if (currentContent) {
			currentContent.replaceWith(rendered);
		}
		if (latestCitations.length) {
			renderSourcesPanel(messageElement, latestCitations);
		}
		const bubble = messageElement.querySelector(".message-bubble");
		if (bubble && !bubble.querySelector(".message-actions")) {
			bubble.appendChild(
				buildMessageActions("assistant", messageElement, {
					prompt: callbacks.prompt,
					callbacks,
				}),
			);
		}
		renderFollowUpSuggestions(chatState.mode, (followPrompt) =>
			sendMessage(followPrompt, callbacks),
		);
	} else if (!messageElement.classList.contains("error-state")) {
		if (toolItems.length > 0) {
			const rendered = renderMessageContent("Completed.", "assistant");
			const currentContent = messageElement.querySelector(".message-content");
			if (currentContent) currentContent.replaceWith(rendered);
			const bubble = messageElement.querySelector(".message-bubble");
			if (bubble && !bubble.querySelector(".message-actions")) {
				bubble.appendChild(
					buildMessageActions("assistant", messageElement, {
						prompt: callbacks.prompt,
						callbacks,
					}),
				);
			}
		} else {
			updateMessage(
				messageElement,
				"I didn't receive a response. Please try again.",
				null,
				{ isError: true, prompt: callbacks.prompt, callbacks },
			);
		}
	}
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
		if (res.modes) {
			const filtered = {};
			for (const key of PRIMARY_UI_MODES) {
				if (res.modes[key]) {
					filtered[key] =
						key === "assistant"
							? {
								...res.modes[key],
								label: "AI Assistant",
								description:
									"General reasoning, real-time Q&A, research, writing, and analysis.",
							}
							: res.modes[key];
				}
			}
			if (Object.keys(filtered).length > 0) {
				chatState.modes = filtered;
			}
		}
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
