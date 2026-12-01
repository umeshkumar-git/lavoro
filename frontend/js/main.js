/**
 * Lavoro — Main Controller & Application Bootstrap
 * Coordinates view navigation, modals, dashboard metrics,
 * knowledge base RAG interactions, and global UI event bindings.
 */

import { apiDelete, apiGet, apiPatch, apiPost } from "./api.js";
import {
	handleDemoLogin,
	handleResetSession,
	handleSaveProfile,
	initAuth,
	loadProfile,
	populateProfileForm,
	updateGreetingHeading,
} from "./auth.js";
import {
	autoGrowTextarea,
	closeModeMenu,
	handleFileUpload,
	loadModes,
	renderConversationHistory,
	resetChatSession,
	sendMessage,
	setChatConversationId,
	setMode,
	stopStreaming,
	toggleModeMenu,
	toggleVoiceInput,
} from "./chat.js";
import {
	conversationState,
	createConversationApi,
	deleteConversationApi,
	fetchConversationMessagesApi,
	fetchConversations,
	filterConversations,
	formatRelativeTimestamp,
	renameConversationApi,
	renderSidebarConversations,
	setActiveConversationId,
	setDrawerOpen,
	togglePinConversationApi,
} from "./conversations.js";
import {
	handleContinueResearch,
	handleConvertResearchToTasks,
	handleExportResearch,
	handleRunResearch,
	loadResearchReports,
	renderResearchView,
} from "./research.js";
import {
	handleCreateReminder,
	handleCreateTask,
	loadPlannerData,
	normalizePriority,
	plannerData,
	renderBriefingView,
	renderPlannerView,
	renderRemindersView,
	renderTasksView,
	setTaskFilter,
} from "./tasks.js";

const appState = {
	view: "assistant",
	theme: localStorage.getItem("lavoro-theme") || "light",
	health: { status: "healthy", model: "gemini-3-flash-preview" },
	knowledgeDocs: [],
	userMemories: [],
	conversations: [],
	dashboardMetrics: null,
};

function el(tag, cls, text, children) {
	const n = document.createElement(tag);
	if (cls) n.className = cls;
	if (text !== undefined && text !== null) n.textContent = text;
	if (children) {
		for (const c of children) {
			if (c) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
		}
	}
	return n;
}

export function openModal(id) {
	const m = document.getElementById(id);
	if (m) {
		m.hidden = false;
		m.classList.add("open");
	}
}

export function closeModal(id) {
	const m = document.getElementById(id);
	if (m) {
		m.hidden = true;
		m.classList.remove("open");
	}
}

export function showToast(message) {
	const container = document.getElementById("toastContainer");
	if (!container) return;
	const toast = el("div", "toast", message);
	container.appendChild(toast);
	requestAnimationFrame(() => toast.classList.add("show"));
	setTimeout(() => {
		toast.classList.remove("show");
		setTimeout(() => toast.remove(), 250);
	}, 3200);
}

export function applyTheme(theme) {
	appState.theme = theme;
	document.documentElement.setAttribute("data-theme", theme);
	localStorage.setItem("lavoro-theme", theme);
}

export const toggleTheme = () => applyTheme(appState.theme === "dark" ? "light" : "dark");

export function setView(viewName) {
	appState.view = viewName;
	document
		.querySelectorAll(".nav-item")
		.forEach((b) => b.classList.toggle("active", b.dataset.view === viewName));
	document
		.querySelectorAll(".mobile-nav-btn")
		.forEach((b) => b.classList.toggle("active", b.dataset.view === viewName));

	const targetId = `view${viewName.charAt(0).toUpperCase()}${viewName.slice(1)}`;
	document.querySelectorAll(".view-pane").forEach((s) => {
		const match = s.id.toLowerCase() === targetId.toLowerCase();
		s.hidden = !match;
		s.classList.toggle("active", match);
	});

	const titles = {
		assistant: "Assistant Concierge",
		tasks: "Tasks & Priorities",
		planner: "Daily Time-Blocking",
		reminders: "Alerts & Reminders",
		briefing: "Executive Morning Briefing",
		knowledge: "Knowledge Base (RAG)",
		research: "Deep Research Agent",
		conversations: "Conversation History",
		dashboard: "Productivity Metrics",
	};
	const titleEl =
		document.getElementById("currentViewLabel") ||
		document.getElementById("headerViewTitle");
	if (titleEl) titleEl.textContent = titles[viewName] || "Lavoro";
	renderCurrentView();
}

function getChatCallbacks() {
	return {
		showToast,
		onConversationBound: (convId) => {
			setActiveConversationId(convId);
			loadConversations();
		},
		onToolExecuted: () => loadPlannerData().then(renderCurrentView),
		onStreamCompleted: () => {
			loadPlannerData().then(renderCurrentView);
			loadDashboardMetrics();
			loadConversations();
		},
	};
}

export function dispatchChatPrompt(prompt) {
	setView("assistant");
	sendMessage(prompt, getChatCallbacks());
}

export function renderCurrentView() {
	const callbacks = {
		showToast,
		onDataChanged: loadDashboardMetrics,
		onAiBreakdown: (title) => {
			dispatchChatPrompt(
				`Break down this task into 3-4 concrete steps: "${title}"`,
			);
		},
		onAiReply: (from, subject) => {
			setMode("email");
			dispatchChatPrompt(
				`Draft a concise, professional reply to ${from} regarding: "${subject}"`,
			);
		},
	};
	if (appState.view === "tasks") renderTasksView(callbacks);
	else if (appState.view === "reminders") renderRemindersView(callbacks);
	else if (appState.view === "planner") renderPlannerView(callbacks);
	else if (appState.view === "briefing") renderBriefingView(callbacks);
	else if (appState.view === "knowledge") renderKnowledgeView();
	else if (appState.view === "research")
		renderResearchView({
			showToast,
			onTasksCreated: async () => {
				await loadPlannerData();
				loadDashboardMetrics();
			},
		});
	else if (appState.view === "conversations") renderConversationsView();
	else if (appState.view === "dashboard") renderDashboardView();
}

export async function loadHealth() {
	try {
		const data = await apiGet("/api/health");
		if (data.status) appState.health.status = data.status;
		if (data.model) appState.health.model = data.model;
		const label = document.getElementById("healthLabel");
		const badge = document.getElementById("healthBadge");
		const dot = document.getElementById("sidebarStatusDot");
		const diag = document.getElementById("diagModel");
		if (label) label.textContent = data.status === "healthy" ? "Online" : "Degraded";
		if (badge)
			badge.className = `health-badge ${data.status === "healthy" ? "healthy" : "warning"}`;
		if (dot)
			dot.className = `status-dot ${data.status === "healthy" ? "online" : "busy"}`;
		if (diag) diag.textContent = data.model || "Gemini 3 Flash";
	} catch {
		/* ignore */
	}
}

export async function loadDashboardMetrics() {
	try {
		const res = await apiGet("/api/dashboard/summary");
		if (res.metrics) {
			appState.dashboardMetrics = res.metrics;
			if (appState.view === "dashboard") renderDashboardView();
		}
	} catch {
		/* ignore */
	}
}

export function renderDashboardView() {
	const grid = document.getElementById("dashboardMetricsGrid");
	const bars = document.getElementById("dashboardPriorityBars");
	const tasks = plannerData.tasks || [];
	const completed = tasks.filter((t) => t.status === "done").length;
	const rate = tasks.length > 0 ? Math.round((completed / tasks.length) * 100) : 0;
	const remCount = (plannerData.reminders || []).filter((r) => !r.done).length;
	const totalAi =
		appState.dashboardMetrics?.totalMessages || appState.conversations.length || 0;

	if (grid) {
		const metric = (lbl, val, sub) =>
			el("div", "metric-card", null, [
				el("span", "metric-label", lbl),
				el("div", "metric-value", val),
				el("span", "metric-sub", sub),
			]);
		grid.replaceChildren(
			metric(
				"Completed Tasks",
				`${completed} / ${tasks.length}`,
				`${rate}% completion rate`,
			),
			metric("Focus Blocks", "3", "Deep work intervals"),
			metric("Active Reminders", String(remCount), "Scheduled alerts"),
			metric("AI Interactions", String(totalAi), "Conversations & queries"),
		);
	}

	if (bars) {
		const high = tasks.filter((t) => normalizePriority(t.priority) === "high").length;
		const med = tasks.filter(
			(t) => normalizePriority(t.priority) === "medium",
		).length;
		const low = tasks.filter((t) => normalizePriority(t.priority) === "low").length;
		const max = Math.max(high, med, low, 1);

		const makeBar = (label, count, fill) => {
			const fillEl = el("div", `priority-bar-fill ${fill}`);
			fillEl.style.width = `${(count / max) * 100}%`;
			return el("div", "priority-bar-row", null, [
				el("span", "priority-bar-label", label),
				el("div", "priority-bar-track", null, [fillEl]),
				el("span", "priority-bar-count", String(count)),
			]);
		};
		bars.replaceChildren(
			makeBar("High Priority", high, "fill-high"),
			makeBar("Medium", med, "fill-med"),
			makeBar("Low", low, "fill-low"),
		);
	}
}

function getConversationHandlers() {
	return {
		onSelect: (id) => openConversation(id, { switchToAssistant: true }),
		onTogglePin: async (conv) => {
			try {
				await togglePinConversationApi(conv.id, !conv.isPinned);
				refreshConversationUI();
				showToast(conv.isPinned ? "Conversation unpinned." : "Conversation pinned.");
			} catch {
				showToast("Failed to update pin status.");
			}
		},
		onRequestRename: (conv) => {
			conversationState.pendingRenameId = conv.id;
			const input = document.getElementById("renameConvInput");
			if (input) input.value = conv.title || "";
			openModal("renameConvModal");
			setTimeout(() => input?.focus(), 50);
		},
		onRequestDelete: (conv) => {
			conversationState.pendingDeleteId = conv.id;
			const preview = document.getElementById("deleteConvTitlePreview");
			if (preview) {
				preview.textContent = `Permanently delete "${conv.title || "New Conversation"}" and all of its messages?`;
			}
			openModal("deleteConvModal");
		},
	};
}

export function refreshConversationUI() {
	appState.conversations = conversationState.conversations;
	renderSidebarConversations(getConversationHandlers());
	if (appState.view === "conversations") {
		renderConversationsView();
	}
}

export async function openConversation(id, options = {}) {
	if (!id) return;
	try {
		setActiveConversationId(id);
		setChatConversationId(id);
		const messages = await fetchConversationMessagesApi(id);
		renderConversationHistory(messages, id, getChatCallbacks());
		refreshConversationUI();
		if (options.switchToAssistant) {
			setView("assistant");
		}
		if (typeof window !== "undefined" && window.innerWidth <= 1024) {
			setDrawerOpen(false);
		}
	} catch {
		showToast("Could not load conversation messages.");
	}
}

export async function startNewConversation() {
	try {
		const conv = await createConversationApi("New Conversation");
		resetChatSession({ keepConversationId: true });
		if (conv?.id) setChatConversationId(conv.id);
		refreshConversationUI();
		setView("assistant");
		showToast("Started a new conversation.");
	} catch {
		setActiveConversationId(null);
		resetChatSession();
		refreshConversationUI();
		setView("assistant");
	}
}

export async function loadConversations() {
	try {
		await fetchConversations();
		refreshConversationUI();
	} catch {
		/* ignore */
	}
}

export function renderConversationsView() {
	const c = document.getElementById("conversationsListContainer");
	if (!c) return;
	const filterVal =
		document.getElementById("conversationsViewSearchInput")?.value || "";
	const list = filterConversations(conversationState.conversations, filterVal);

	if (!list.length) {
		const btnEl = el("button", "btn-secondary", "Open Assistant");
		btnEl.onclick = () => setView("assistant");
		c.replaceChildren(
			el("div", "empty-state-box", null, [
				el(
					"p",
					null,
					filterVal
						? "No conversations match your filter."
						: "No recorded conversations yet.",
				),
				btnEl,
			]),
		);
		return;
	}

	const handlers = getConversationHandlers();
	c.replaceChildren(
		...list.map((conv) => {
			const openBtn = el("button", "btn-secondary btn-xs", "Open");
			openBtn.type = "button";
			openBtn.setAttribute("aria-label", `Open conversation ${conv.title}`);
			openBtn.onclick = () => handlers.onSelect(conv.id);

			const pinBtn = el(
				"button",
				"btn-secondary btn-xs",
				conv.isPinned ? "Unpin" : "Pin",
			);
			pinBtn.type = "button";
			pinBtn.setAttribute(
				"aria-label",
				conv.isPinned ? `Unpin ${conv.title}` : `Pin ${conv.title}`,
			);
			pinBtn.onclick = () => handlers.onTogglePin(conv);

			const renameBtn = el("button", "btn-secondary btn-xs", "Rename");
			renameBtn.type = "button";
			renameBtn.setAttribute("aria-label", `Rename ${conv.title}`);
			renameBtn.onclick = () => handlers.onRequestRename(conv);

			const deleteBtn = el("button", "btn-danger btn-xs", "Delete");
			deleteBtn.type = "button";
			deleteBtn.setAttribute("aria-label", `Delete ${conv.title}`);
			deleteBtn.onclick = () => handlers.onRequestDelete(conv);

			const titleRow = el("div", "conversation-card-header", null, [
				el("div", "conversation-card-title-wrap", null, [
					conv.isPinned ? el("span", "conv-pin-badge", "★ Pinned") : null,
					el("strong", null, conv.title || "New Conversation"),
				]),
				el(
					"span",
					"conv-card-time",
					formatRelativeTimestamp(conv.updatedAt || conv.createdAt),
				),
			]);

			return el("div", "conversation-card", null, [
				titleRow,
				el("div", "conversation-card-actions", null, [
					openBtn,
					pinBtn,
					renameBtn,
					deleteBtn,
				]),
			]);
		}),
	);
}

export async function loadKnowledgeData() {
	try {
		const [docsRes, memRes] = await Promise.allSettled([
			apiGet("/api/rag/documents"),
			apiGet("/api/memories"),
		]);
		if (docsRes.status === "fulfilled" && Array.isArray(docsRes.value.documents)) {
			appState.knowledgeDocs = docsRes.value.documents;
		}
		if (memRes.status === "fulfilled" && Array.isArray(memRes.value.memories)) {
			appState.userMemories = memRes.value.memories;
		}
	} catch {
		/* ignore */
	}
}

export function renderKnowledgeView() {
	const docsGrid = document.getElementById("knowledgeDocumentsList");
	if (docsGrid) {
		if (!appState.knowledgeDocs.length) {
			const btnEl = el("button", "btn-secondary", "Add your first note");
			btnEl.onclick = () => openModal("docModal");
			docsGrid.replaceChildren(
				el("div", "empty-state-box", null, [
					el("p", null, "Lavoro remembers your uploaded PDF, DOCX, TXT, and Markdown files."),
					btnEl,
				]),
			);
		} else {
			docsGrid.replaceChildren(
				...appState.knowledgeDocs.map((d) => {
					const title = d.title || d.metadata?.title || "Knowledge Note";
					const preview = d.preview || d.content || "";
					const tagText = d.tags || d.metadata?.tags || d.fileType || "Indexed";
					const chunkLabel = d.chunkCount ? ` · ${d.chunkCount} chunk(s)` : "";
					const cardChildren = [
						el("h4", null, title),
						el("p", null, preview),
						el("div", "doc-card-footer", null, [
							el("span", "doc-card-meta", `${tagText}${chunkLabel}`),
							d.id
								? (() => {
										const delBtn = el("button", "btn-danger btn-xs", "Delete");
										delBtn.type = "button";
										delBtn.setAttribute("aria-label", `Delete document ${title}`);
										delBtn.onclick = async () => {
											try {
												await apiDelete(`/api/rag/documents/${encodeURIComponent(d.id)}`);
												appState.knowledgeDocs = appState.knowledgeDocs.filter(
													(item) => item.id !== d.id,
												);
												renderKnowledgeView();
												showToast("Document deleted.");
											} catch {
												showToast("Could not delete document.");
											}
										};
										return delBtn;
									})()
								: null,
						]),
					];
					return el("div", "doc-summary-card", null, cardChildren);
				}),
			);
		}
	}

	const memContainer = document.getElementById("memoriesListContainer");
	if (memContainer) {
		if (!appState.userMemories.length) {
			memContainer.replaceChildren(
				el("p", "drawer-empty", "No persistent memories saved yet."),
			);
		} else {
			memContainer.replaceChildren(
				...appState.userMemories.map((mem) => {
					const toggleBtn = el(
						"button",
						"btn-secondary btn-xs",
						mem.approved ? "Active" : "Paused",
					);
					toggleBtn.type = "button";
					toggleBtn.setAttribute("aria-pressed", String(Boolean(mem.approved)));
					toggleBtn.setAttribute(
						"aria-label",
						`${mem.approved ? "Active — pause" : "Paused — approve"} memory ${mem.content}`,
					);
					toggleBtn.onclick = async () => {
						try {
							const res = await apiPatch(`/api/memories/${encodeURIComponent(mem.id)}`, {
								approved: !mem.approved,
							});
							if (res.memory) {
								mem.approved = res.memory.approved;
								renderKnowledgeView();
							}
						} catch {
							showToast("Failed to update memory status.");
						}
					};

					const delBtn = el("button", "btn-danger btn-xs", "Delete");
					delBtn.type = "button";
					delBtn.setAttribute("aria-label", `Delete memory ${mem.content}`);
					delBtn.onclick = async () => {
						try {
							await apiDelete(`/api/memories/${encodeURIComponent(mem.id)}`);
							appState.userMemories = appState.userMemories.filter((m) => m.id !== mem.id);
							renderKnowledgeView();
							showToast("Memory deleted.");
						} catch {
							showToast("Failed to delete memory.");
						}
					};

					return el("div", "memory-row-card", null, [
						el("div", "memory-row-info", null, [
							el("span", "quality-badge", mem.category || "preference"),
							el("span", "memory-row-text", mem.content),
						]),
						el("div", "memory-row-actions", null, [toggleBtn, delBtn]),
					]);
				}),
			);
		}
	}
}

export async function handleDocumentFileUpload(e) {
	const file = e.target?.files?.[0];
	if (!file) return;

	try {
		const buffer = await file.arrayBuffer();
		const bytes = new Uint8Array(buffer);
		let binary = "";
		for (let i = 0; i < bytes.length; i++) {
			binary += String.fromCharCode(bytes[i]);
		}
		const contentBase64 = btoa(binary);

		const res = await apiPost("/api/rag/upload", {
			filename: file.name,
			contentBase64,
		});
		if (res.document) {
			appState.knowledgeDocs.unshift(res.document);
			renderKnowledgeView();
			showToast(`Indexed "${res.document.title}" (${res.document.chunkCount} chunks).`);
		}
	} catch {
		showToast("Could not upload document. Supported formats: PDF, DOCX, TXT, MD (<= 5MB).");
	} finally {
		if (e.target) e.target.value = "";
	}
}

export async function handleAddMemory(e) {
	e.preventDefault();
	const contentEl = document.getElementById("memoryContentInput");
	const categoryEl = document.getElementById("memoryCategorySelect");
	const content = contentEl?.value?.trim();
	if (!content) return;

	try {
		const res = await apiPost("/api/memories", {
			category: categoryEl?.value || "preference",
			content,
			approved: true,
		});
		if (res.memory) {
			appState.userMemories.unshift(res.memory);
			if (contentEl) contentEl.value = "";
			renderKnowledgeView();
			showToast("Persistent memory saved.");
		}
	} catch {
		showToast("Could not save memory.");
	}
}

export async function handleAddDocument(e) {
	e.preventDefault();
	const titleInput =
		document.getElementById("docTitle") || document.getElementById("docTitleInput");
	const contentInput =
		document.getElementById("docContent") ||
		document.getElementById("docContentInput");
	const tagsInput =
		document.getElementById("docCategory") || document.getElementById("docTagsInput");
	const title = titleInput?.value?.trim();
	const content = contentInput?.value?.trim();
	if (!content) return;

	try {
		const res = await apiPost("/api/rag/index", {
			documents: [
				{
					id: `doc-${Date.now()}`,
					title: title || "Untitled Note",
					content,
					tags: tagsInput?.value?.trim(),
				},
			],
		});
		await loadKnowledgeData();
		if (res && !appState.knowledgeDocs.length) {
			appState.knowledgeDocs.unshift({
				title: title || "Untitled Note",
				preview: content.slice(0, 180),
				tags: tagsInput?.value?.trim(),
			});
		}
		if (titleInput) titleInput.value = "";
		if (contentInput) contentInput.value = "";
		if (tagsInput) tagsInput.value = "";
		closeModal("docModal");
		renderKnowledgeView();
		showToast("Document indexed into knowledge base.");
	} catch {
		showToast("Could not index document.");
	}
}

export async function handleKnowledgeSearch(e) {
	e.preventDefault();
	const query = document.getElementById("knowledgeQueryInput")?.value?.trim();
	if (!query) return;

	const stack = document.getElementById("knowledgeSearchResults");
	const list = document.getElementById("knowledgeResultsList");
	if (!stack || !list) return;
	stack.hidden = false;
	list.replaceChildren(el("p", null, "Searching knowledge base..."));

	try {
		const res = await apiPost("/api/rag/query", { query, limit: 5 });
		const results = res.results || [];
		if (!results.length) {
			list.replaceChildren(el("p", null, "No matching knowledge entries found."));
			return;
		}
		list.replaceChildren(
			...results.map((r, idx) =>
				el("div", "knowledge-result-item", null, [
					el(
						"h5",
						null,
						`[Doc ${idx + 1}] ${r.metadata?.title || r.metadata?.filename || "Matching Context"}`,
					),
					el("p", null, r.content),
					el("span", null, `Relevance: ${Math.round((r.score || 0.8) * 100)}%`),
				]),
			),
		);
	} catch {
		list.replaceChildren(el("p", null, "Error executing knowledge search."));
	}
}

export function clearKnowledgeSearch() {
	const input = document.getElementById("knowledgeQueryInput");
	if (input) input.value = "";
	const stack = document.getElementById("knowledgeSearchResults");
	if (stack) stack.hidden = true;
}

function bindGlobalEvents() {
	const on = (id, evt, fn) => document.getElementById(id)?.addEventListener(evt, fn);

	document
		.querySelectorAll(".nav-item")
		.forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));
	document
		.querySelectorAll(".mobile-nav-btn")
		.forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));
	document
		.querySelectorAll(".modal-backdrop")
		.forEach((b) =>
			b.addEventListener("click", (e) => e.target === b && closeModal(b.id)),
		);

	on("openSettingsBtn", "click", () => {
		populateProfileForm();
		openModal("settingsModal");
	});
	on("userAvatarBtn", "click", () => {
		populateProfileForm();
		openModal("settingsModal");
	});
	on("closeSettingsBtn", "click", () => closeModal("settingsModal"));
	on("addDocBtn", "click", () => openModal("docModal"));
	on("closeDocBtn", "click", () => closeModal("docModal"));
	on("closeRenameConvBtn", "click", () => closeModal("renameConvModal"));
	on("cancelRenameConvBtn", "click", () => closeModal("renameConvModal"));
	on("closeDeleteConvBtn", "click", () => closeModal("deleteConvModal"));
	on("cancelDeleteConvBtn", "click", () => closeModal("deleteConvModal"));
	on("brandLogoBtn", "click", () => setView("assistant"));
	on("themeToggleBtn", "click", toggleTheme);
	on("stopBtn", "click", stopStreaming);
	on("newChatHeaderBtn", "click", startNewConversation);
	on("sidebarNewChatBtn", "click", startNewConversation);
	on("resetChatFromHistoryBtn", "click", startNewConversation);
	on("toggleChatSidebarBtn", "click", () => {
		if (appState.view !== "assistant") setView("assistant");
		setDrawerOpen(!conversationState.drawerOpen);
	});
	on("mobileMenuTrigger", "click", () => {
		if (appState.view !== "assistant") setView("assistant");
		setDrawerOpen(!conversationState.drawerOpen);
	});
	on("closeChatSidebarBtn", "click", () => setDrawerOpen(false));
	on("drawerBackdrop", "click", () => setDrawerOpen(false));
	on("conversationSearchInput", "input", (e) => {
		conversationState.searchQuery = e.target.value || "";
		renderSidebarConversations(getConversationHandlers());
	});
	on("conversationsViewSearchInput", "input", () => renderConversationsView());

	on("renameConvForm", "submit", async (e) => {
		e.preventDefault();
		const id = conversationState.pendingRenameId;
		const title = document.getElementById("renameConvInput")?.value?.trim();
		if (!id || !title) return;
		try {
			await renameConversationApi(id, title);
			closeModal("renameConvModal");
			refreshConversationUI();
			showToast("Conversation renamed.");
		} catch {
			showToast("Could not rename conversation.");
		}
	});

	on("confirmDeleteConvBtn", "click", async () => {
		const id = conversationState.pendingDeleteId;
		if (!id) return;
		const wasActive = id === conversationState.activeConversationId;
		try {
			await deleteConversationApi(id);
			closeModal("deleteConvModal");
			if (wasActive) resetChatSession();
			refreshConversationUI();
			showToast("Conversation deleted.");
		} catch {
			showToast("Could not delete conversation.");
		}
	});

	on("voiceBtn", "click", () => toggleVoiceInput(showToast));
	on("quickAddTaskBtn", "click", () =>
		document.getElementById("taskTitleInput")?.focus(),
	);
	on("demoLoginBtn", "click", async () => {
		await handleDemoLogin(showToast, () => closeModal("settingsModal"));
		await loadConversations();
	});
	on("logoutBtn", "click", handleResetSession);
	on("clearKnowledgeSearchBtn", "click", clearKnowledgeSearch);

	on("refreshBriefingBtn", "click", async () => {
		await loadPlannerData();
		renderCurrentView();
		showToast("Briefing refreshed with live weather.");
	});
	on("askAiBriefingBtn", "click", () => {
		setMode("briefing");
		dispatchChatPrompt("Deliver my morning briefing.");
	});
	on("aiPlanDayBtn", "click", () => {
		setMode("planner");
		dispatchChatPrompt("Plan my day based on scheduled tasks and events.");
	});
	on("refreshDashboardBtn", "click", async () => {
		await loadDashboardMetrics();
		renderDashboardView();
		showToast("Productivity metrics updated.");
	});

	on("chatForm", "submit", (e) => {
		e.preventDefault();
		sendMessage(null, getChatCallbacks());
	});
	on("inlineTaskForm", "submit", (e) =>
		handleCreateTask(e, { showToast, onDataChanged: loadDashboardMetrics }),
	);
	on("inlineReminderForm", "submit", (e) =>
		handleCreateReminder(e, {
			showToast,
			onDataChanged: loadDashboardMetrics,
		}),
	);
	on("knowledgeSearchForm", "submit", handleKnowledgeSearch);
	on("addMemoryForm", "submit", handleAddMemory);
	on("docUploadFileInput", "change", handleDocumentFileUpload);
	const docUploadLabel = document.querySelector('label[for="docUploadFileInput"]');
	docUploadLabel?.addEventListener("keydown", (e) => {
		if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			document.getElementById("docUploadFileInput")?.click();
		}
	});
	on("researchForm", "submit", (e) =>
		handleRunResearch(e, {
			showToast,
			onTasksCreated: async () => {
				await loadPlannerData();
				loadDashboardMetrics();
			},
		}),
	);
	on("continueResearchForm", "submit", (e) =>
		handleContinueResearch(e, { showToast }),
	);
	on("convertResearchTasksBtn", "click", () =>
		handleConvertResearchToTasks({
			showToast,
			onTasksCreated: async () => {
				await loadPlannerData();
				loadDashboardMetrics();
			},
		}),
	);
	on("exportResearchMdBtn", "click", () =>
		handleExportResearch("md", { showToast }),
	);
	on("exportResearchPdfBtn", "click", () =>
		handleExportResearch("html", { showToast }),
	);
	on("addDocForm", "submit", handleAddDocument);
	on("profileForm", "submit", (e) =>
		handleSaveProfile(e, showToast, () => closeModal("settingsModal")),
	);

	document.addEventListener("keydown", (e) => {
		if (e.key === "Escape") {
			document
				.querySelectorAll(".modal-backdrop:not([hidden])")
				.forEach((m) => closeModal(m.id));
			closeModeMenu();
			if (conversationState.drawerOpen && window.innerWidth <= 1024) {
				setDrawerOpen(false);
			}
		}
		if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
			e.preventDefault();
			toggleModeMenu();
		}
	});

	const modeBtn = document.getElementById("modeSelectorBtn");
	modeBtn?.addEventListener("click", (e) => {
		e.stopPropagation();
		toggleModeMenu();
	});
	document.addEventListener("click", (e) => {
		const menu = document.getElementById("modeMenu");
		if (
			menu &&
			!menu.hidden &&
			!menu.contains(e.target) &&
			!modeBtn?.contains(e.target)
		)
			closeModeMenu();
	});

	const userInput = document.getElementById("userInput");
	userInput?.addEventListener("input", autoGrowTextarea);
	userInput?.addEventListener("keydown", (e) => {
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			document.getElementById("chatForm")?.requestSubmit();
		}
	});

	document.getElementById("fileInput")?.addEventListener("change", handleFileUpload);
	const attachLabel = document.querySelector('label[for="fileInput"]');
	attachLabel?.addEventListener("keydown", (e) => {
		if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			document.getElementById("fileInput")?.click();
		}
	});
	document.querySelectorAll(".action-pill").forEach((pill) =>
		pill.addEventListener("click", () => {
			dispatchChatPrompt(pill.dataset.prompt);
		}),
	);
	document.querySelectorAll(".composer-chip-btn").forEach((chip) =>
		chip.addEventListener("click", () => {
			if (chip.dataset.quickMode) setMode(chip.dataset.quickMode);
		}),
	);
	document.querySelectorAll("[data-task-filter]").forEach((tab) =>
		tab.addEventListener("click", () => {
			setTaskFilter(tab.dataset.taskFilter);
			document
				.querySelectorAll("[data-task-filter]")
				.forEach((t) => {
					const isActive = t === tab;
					t.classList.toggle("active", isActive);
					t.setAttribute("aria-selected", isActive ? "true" : "false");
				});
			renderTasksView({ showToast, onDataChanged: loadDashboardMetrics });
		}),
	);
}

async function initApp() {
	applyTheme(appState.theme);
	bindGlobalEvents();
	await initAuth();
	updateGreetingHeading();

	await Promise.allSettled([
		loadHealth(),
		loadProfile(),
		loadPlannerData(),
		loadModes(),
		loadDashboardMetrics(),
		loadConversations(),
		loadResearchReports(),
		loadKnowledgeData(),
	]);

	if (
		conversationState.activeConversationId &&
		conversationState.conversations.some(
			(c) => c.id === conversationState.activeConversationId,
		)
	) {
		await openConversation(conversationState.activeConversationId, {
			switchToAssistant: false,
		});
	}

	renderCurrentView();
	document.getElementById("userInput")?.focus();
}

if (document.readyState === "loading") {
	document.addEventListener("DOMContentLoaded", initApp);
} else {
	initApp();
}
