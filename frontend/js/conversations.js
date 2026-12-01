/**
 * Lavoro — Multi-Conversation Sidebar & History Controller
 * Manages conversation list, chronological grouping, search filtering,
 * pinning, renaming, and deletion workflows.
 */

import { apiDelete, apiGet, apiPatch, apiPost } from "./api.js";

const ACTIVE_CONV_STORAGE_KEY = "lavoro-active-conversation-id";

export const conversationState = {
	conversations: [],
	activeConversationId:
		typeof localStorage !== "undefined"
			? localStorage.getItem(ACTIVE_CONV_STORAGE_KEY)
			: null,
	searchQuery: "",
	drawerOpen: false,
	pendingRenameId: null,
	pendingDeleteId: null,
};

function el(tag, cls, text, children) {
	const node = document.createElement(tag);
	if (cls) node.className = cls;
	if (text !== undefined && text !== null) node.textContent = text;
	if (children) {
		for (const c of children) {
			if (c) {
				node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
			}
		}
	}
	return node;
}

export function setActiveConversationId(id) {
	conversationState.activeConversationId = id || null;
	if (typeof localStorage !== "undefined") {
		if (id) localStorage.setItem(ACTIVE_CONV_STORAGE_KEY, id);
		else localStorage.removeItem(ACTIVE_CONV_STORAGE_KEY);
	}
}

export function formatRelativeTimestamp(isoString) {
	if (!isoString) return "";
	const date = new Date(isoString);
	if (Number.isNaN(date.getTime())) return "";
	const now = new Date();
	const diffMs = now.getTime() - date.getTime();
	const diffMins = Math.floor(diffMs / 60000);
	if (diffMins < 1) return "Just now";
	if (diffMins < 60) return `${diffMins}m ago`;
	const diffHours = Math.floor(diffMins / 60);
	if (diffHours < 24 && date.toDateString() === now.toDateString()) {
		return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	}
	const yesterday = new Date(now);
	yesterday.setDate(now.getDate() - 1);
	if (date.toDateString() === yesterday.toDateString()) {
		return "Yesterday";
	}
	return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function groupConversationsByDate(conversations = [], now = new Date()) {
	const groups = [
		{ label: "Pinned", items: [] },
		{ label: "Today", items: [] },
		{ label: "Yesterday", items: [] },
		{ label: "Previous 7 Days", items: [] },
		{ label: "Older", items: [] },
	];

	const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const startOfYesterday = new Date(startOfToday);
	startOfYesterday.setDate(startOfToday.getDate() - 1);
	const startOfWeek = new Date(startOfToday);
	startOfWeek.setDate(startOfToday.getDate() - 7);

	for (const conv of conversations) {
		if (conv.isPinned) {
			groups[0].items.push(conv);
			continue;
		}
		const ts = new Date(conv.updatedAt || conv.createdAt || now);
		if (Number.isNaN(ts.getTime()) || ts >= startOfToday) {
			groups[1].items.push(conv);
		} else if (ts >= startOfYesterday) {
			groups[2].items.push(conv);
		} else if (ts >= startOfWeek) {
			groups[3].items.push(conv);
		} else {
			groups[4].items.push(conv);
		}
	}

	return groups.filter((g) => g.items.length > 0);
}

export function filterConversations(conversations = [], query = "") {
	const q = String(query || "").trim().toLowerCase();
	if (!q) return conversations;
	return conversations.filter((c) =>
		String(c.title || "").toLowerCase().includes(q),
	);
}

export async function fetchConversations() {
	const res = await apiGet("/api/conversations");
	if (Array.isArray(res.conversations)) {
		conversationState.conversations = res.conversations;
		if (
			conversationState.activeConversationId &&
			!res.conversations.some(
				(c) => c.id === conversationState.activeConversationId,
			)
		) {
			setActiveConversationId(null);
		}
	}
	return conversationState.conversations;
}

export async function createConversationApi(title = "New Conversation") {
	const res = await apiPost("/api/conversations", { title });
	if (res.conversation) {
		conversationState.conversations.unshift(res.conversation);
		setActiveConversationId(res.conversation.id);
	}
	return res.conversation;
}

export async function fetchConversationMessagesApi(id) {
	const res = await apiGet(`/api/conversations/${encodeURIComponent(id)}/messages`);
	return res.messages || [];
}

export async function renameConversationApi(id, title) {
	const res = await apiPatch(`/api/conversations/${encodeURIComponent(id)}`, {
		title,
	});
	if (res.conversation) {
		const idx = conversationState.conversations.findIndex((c) => c.id === id);
		if (idx >= 0) conversationState.conversations[idx] = res.conversation;
	}
	return res.conversation;
}

export async function togglePinConversationApi(id, isPinned) {
	const res = await apiPatch(`/api/conversations/${encodeURIComponent(id)}`, {
		isPinned: Boolean(isPinned),
	});
	if (res.conversation) {
		const idx = conversationState.conversations.findIndex((c) => c.id === id);
		if (idx >= 0) conversationState.conversations[idx] = res.conversation;
		conversationState.conversations.sort((a, b) => {
			if (Boolean(a.isPinned) !== Boolean(b.isPinned)) {
				return b.isPinned ? 1 : -1;
			}
			return new Date(b.updatedAt) - new Date(a.updatedAt);
		});
	}
	return res.conversation;
}

export async function deleteConversationApi(id) {
	await apiDelete(`/api/conversations/${encodeURIComponent(id)}`);
	conversationState.conversations = conversationState.conversations.filter(
		(c) => c.id !== id,
	);
	if (conversationState.activeConversationId === id) {
		setActiveConversationId(null);
	}
}

export function setDrawerOpen(open) {
	conversationState.drawerOpen = Boolean(open);
	const drawer = document.getElementById("chatHistoryDrawer");
	const backdrop = document.getElementById("drawerBackdrop");
	const toggleBtn = document.getElementById("toggleChatSidebarBtn");
	if (drawer) {
		drawer.hidden = !conversationState.drawerOpen;
		drawer.classList.toggle("open", conversationState.drawerOpen);
	}
	if (backdrop) {
		backdrop.hidden = !conversationState.drawerOpen;
	}
	if (toggleBtn) {
		toggleBtn.setAttribute(
			"aria-expanded",
			conversationState.drawerOpen ? "true" : "false",
		);
	}
}

function makeActionBtn(cls, label, title, onClick) {
	const btn = el("button", cls, label);
	btn.type = "button";
	btn.title = title;
	btn.setAttribute("aria-label", title);
	btn.addEventListener("click", (e) => {
		e.stopPropagation();
		onClick();
	});
	return btn;
}

export function renderSidebarConversations(handlers = {}) {
	const container = document.getElementById("sidebarConversationsList");
	if (!container) return;

	const filtered = filterConversations(
		conversationState.conversations,
		conversationState.searchQuery,
	);

	if (!filtered.length) {
		const emptyText = conversationState.searchQuery
			? "No matching conversations."
			: "No saved chats yet. Start a conversation to build history.";
		container.replaceChildren(el("div", "drawer-empty", emptyText));
		return;
	}

	const groups = groupConversationsByDate(filtered);
	const fragment = document.createDocumentFragment();

	for (const group of groups) {
		const section = el("div", "drawer-group", null, [
			el("div", "drawer-group-label", group.label),
		]);

		for (const conv of group.items) {
			const isActive = conv.id === conversationState.activeConversationId;
			const selectBtn = el("button", "conv-select-btn", null, [
				el("span", "conv-title-text", conv.title || "New Conversation"),
				el(
					"span",
					"conv-time-text",
					formatRelativeTimestamp(conv.updatedAt || conv.createdAt),
				),
			]);
			selectBtn.type = "button";
			selectBtn.addEventListener("click", () => handlers.onSelect?.(conv.id));

			const pinBtn = makeActionBtn(
				`conv-mini-btn${conv.isPinned ? " pinned" : ""}`,
				conv.isPinned ? "★" : "☆",
				conv.isPinned ? `Unpin ${conv.title}` : `Pin ${conv.title}`,
				() => handlers.onTogglePin?.(conv),
			);
			const renameBtn = makeActionBtn(
				"conv-mini-btn",
				"✎",
				`Rename ${conv.title}`,
				() => handlers.onRequestRename?.(conv),
			);
			const deleteBtn = makeActionBtn(
				"conv-mini-btn danger",
				"🗑",
				`Delete ${conv.title}`,
				() => handlers.onRequestDelete?.(conv),
			);

			const row = el(
				"div",
				`conv-item${isActive ? " active" : ""}${conv.isPinned ? " pinned" : ""}`,
				null,
				[
					selectBtn,
					el("div", "conv-item-actions", null, [pinBtn, renameBtn, deleteBtn]),
				],
			);
			row.dataset.conversationId = conv.id;
			section.appendChild(row);
		}

		fragment.appendChild(section);
	}

	container.replaceChildren(fragment);
}
