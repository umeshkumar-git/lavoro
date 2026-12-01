/**
 * Lavoro — Deep Research Workspace Controller
 * Executes bounded multi-query web research via /api/research/stream,
 * renders structured Markdown reports with DOMPurify, curates sources,
 * converts findings to workspace tasks, and exports Markdown / print-PDF.
 */

import { API_URL, SESSION_ID, apiDelete, apiFetch, apiGet, apiPost, getAccessToken } from "./api.js";
import { renderMessageContent } from "./chat.js";

export const researchState = {
	reports: [],
	activeReport: null,
	isRunning: false,
};

function el(tag, cls, text, children) {
	const node = document.createElement(tag);
	if (cls) node.className = cls;
	if (text !== undefined && text !== null) node.textContent = text;
	if (children) {
		for (const c of children) {
			if (c) node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
		}
	}
	return node;
}

function isSafeUrl(raw) {
	try {
		const u = new URL(String(raw || ""));
		return u.protocol === "https:" || u.protocol === "http:";
	} catch {
		return false;
	}
}

export async function loadResearchReports() {
	try {
		const res = await apiGet("/api/research");
		if (Array.isArray(res.reports)) {
			researchState.reports = res.reports;
			if (!researchState.activeReport && res.reports.length > 0) {
				researchState.activeReport = res.reports[0];
			}
		}
	} catch {
		/* ignore */
	}
}

function updateResearchProgress(evt) {
	const box = document.getElementById("researchProgressBox");
	const msgEl = document.getElementById("researchProgressMessage");
	if (!box || !msgEl) return;
	box.hidden = false;
	msgEl.textContent = evt?.message || "Executing deep research...";
}

export function renderResearchView(callbacks = {}) {
	const listEl = document.getElementById("researchReportsList");
	const viewerEl = document.getElementById("researchReportViewer");
	const sourcesEl = document.getElementById("researchSourcesManageList");
	const emptyEl = document.getElementById("researchEmptyState");
	const detailPanel = document.getElementById("researchDetailPanel");

	if (listEl) {
		if (!researchState.reports.length) {
			listEl.replaceChildren(el("p", "drawer-empty", "No saved research reports yet."));
		} else {
			listEl.replaceChildren(
				...researchState.reports.map((rep) => {
					const isActive = researchState.activeReport?.id === rep.id;
					const itemBtn = el(
						"button",
						`research-history-item${isActive ? " active" : ""}`,
						null,
						[
							el("strong", null, rep.objective),
							el(
								"span",
								"research-history-meta",
								`${rep.sources?.length || 0} sources`,
							),
						],
					);
					itemBtn.type = "button";
					itemBtn.addEventListener("click", () => {
						researchState.activeReport = rep;
						renderResearchView(callbacks);
					});
					return itemBtn;
				}),
			);
		}
	}

	const report = researchState.activeReport;
	if (!report) {
		if (emptyEl) emptyEl.hidden = false;
		if (detailPanel) detailPanel.hidden = true;
		return;
	}

	if (emptyEl) emptyEl.hidden = true;
	if (detailPanel) detailPanel.hidden = false;

	if (viewerEl) {
		const rendered = renderMessageContent(report.reportMarkdown || "", "assistant");
		viewerEl.replaceChildren(rendered);
	}

	if (sourcesEl) {
		const sources = report.sources || [];
		if (!sources.length) {
			sourcesEl.replaceChildren(el("p", "drawer-empty", "No verified sources remaining."));
		} else {
			sourcesEl.replaceChildren(
				...sources.map((src) => {
					const link = isSafeUrl(src.url)
						? (() => {
								const a = el("a", "source-link", src.title || src.domain);
								a.href = src.url;
								a.target = "_blank";
								a.rel = "noopener noreferrer";
								return a;
							})()
						: el("span", null, src.title || "Source");

					const removeBtn = el("button", "btn-secondary btn-xs", "Remove");
					removeBtn.type = "button";
					removeBtn.setAttribute("aria-label", `Remove source ${src.title || src.index}`);
					removeBtn.addEventListener("click", async () => {
						try {
							const res = await apiDelete(
								`/api/research/${encodeURIComponent(report.id)}/sources`,
								{ index: src.index },
							);
							if (res.report) {
								updateReportInState(res.report);
								renderResearchView(callbacks);
								callbacks.showToast?.("Source removed and report updated.");
							}
						} catch {
							callbacks.showToast?.("Could not remove source.");
						}
					});

					return el("div", "research-source-row", null, [
						el("div", "research-source-info", null, [
							el("span", "source-index-badge", `[${src.index}]`),
							link,
							el("span", "quality-badge", src.quality || "Medium"),
						]),
						removeBtn,
					]);
				}),
			);
		}
	}
}

function updateReportInState(report) {
	researchState.activeReport = report;
	const idx = researchState.reports.findIndex((r) => r.id === report.id);
	if (idx >= 0) researchState.reports[idx] = report;
	else researchState.reports.unshift(report);
}

export async function handleRunResearch(e, callbacks = {}) {
	e.preventDefault();
	const input = document.getElementById("researchObjectiveInput");
	const submitBtn = document.getElementById("runResearchBtn");
	const objective = input?.value?.trim();
	if (!objective || researchState.isRunning) return;

	researchState.isRunning = true;
	if (submitBtn) submitBtn.disabled = true;
	updateResearchProgress({ message: "Planning bounded research sub-questions..." });

	try {
		const headers = {
			"Content-Type": "application/json",
			"X-Session-Id": SESSION_ID,
		};
		const token = getAccessToken();
		if (token) headers.Authorization = `Bearer ${token}`;

		const res = await fetch(`${API_URL}/api/research/stream`, {
			method: "POST",
			headers,
			body: JSON.stringify({ objective }),
		});
		if (!res.ok || !res.body) throw new Error("Research request failed.");

		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";

		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const blocks = buffer.split("\n\n");
			buffer = blocks.pop() || "";

			for (const block of blocks) {
				let evType = "message";
				let dataStr = "";
				for (const line of block.split("\n")) {
					if (line.startsWith("event:")) evType = line.slice(6).trim();
					else if (line.startsWith("data:")) dataStr = line.replace(/^data:\s?/, "").trim();
				}
				if (!dataStr) continue;
				let payload;
				try {
					payload = JSON.parse(dataStr);
				} catch {
					continue;
				}
				if (evType === "progress") {
					updateResearchProgress(payload);
				} else if (evType === "done" && payload.report) {
					updateReportInState(payload.report);
					if (input) input.value = "";
					renderResearchView(callbacks);
					callbacks.showToast?.("Deep research report generated.");
				} else if (evType === "error") {
					throw new Error(payload.error || "Research failed.");
				}
			}
		}
	} catch (err) {
		callbacks.showToast?.(err.message || "Research execution failed.");
	} finally {
		researchState.isRunning = false;
		if (submitBtn) submitBtn.disabled = false;
		const box = document.getElementById("researchProgressBox");
		if (box) box.hidden = true;
	}
}

export async function handleContinueResearch(e, callbacks = {}) {
	e.preventDefault();
	const report = researchState.activeReport;
	const input = document.getElementById("continueResearchInput");
	const followUp = input?.value?.trim();
	if (!report || !followUp) return;

	try {
		const res = await apiPost(
			`/api/research/${encodeURIComponent(report.id)}/continue`,
			{ followUp },
		);
		if (res.report) {
			updateReportInState(res.report);
			if (input) input.value = "";
			renderResearchView(callbacks);
			callbacks.showToast?.("Research updated with follow-up findings.");
		}
	} catch {
		callbacks.showToast?.("Failed to continue research.");
	}
}

export async function handleConvertResearchToTasks(callbacks = {}) {
	const report = researchState.activeReport;
	if (!report) return;
	try {
		const res = await apiPost(
			`/api/research/${encodeURIComponent(report.id)}/tasks`,
			{},
		);
		await callbacks.onTasksCreated?.();
		callbacks.showToast?.(
			`Created ${res.createdCount || 0} tasks from research findings.`,
		);
	} catch {
		callbacks.showToast?.("Could not convert findings to tasks.");
	}
}

export async function handleExportResearch(format = "md", callbacks = {}) {
	const report = researchState.activeReport;
	if (!report) return;

	try {
		const res = await apiFetch(
			`/api/research/${encodeURIComponent(report.id)}/export?format=${encodeURIComponent(format)}`,
		);
		if (!res.ok) throw new Error("Export failed");
		const text = await res.text();
		const blob = new Blob([text], {
			type: format === "html" ? "text/html" : "text/markdown",
		});
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `research-${report.id}.${format === "html" ? "html" : "md"}`;
		document.body.appendChild(a);
		a.click();
		a.remove();
		URL.revokeObjectURL(url);
		callbacks.showToast?.(`Exported report (${format.toUpperCase()}).`);
	} catch {
		callbacks.showToast?.("Failed to export report.");
	}
}
