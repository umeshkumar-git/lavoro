/**
 * Lavoro — Optional Tasks & Reminders Tool
 * Manages user-created tasks and reminders with safe DOM construction against XSS.
 */

import { apiDelete, apiGet, apiPatch, apiPost } from "./api.js";

export const plannerData = {
	tasks: [],
	reminders: [],
};

let currentTaskFilter = "all";
export const setTaskFilter = (f) => {
	currentTaskFilter = f;
};
export const getTaskFilter = () => currentTaskFilter;

export function normalizePriority(p) {
	const val = String(p || "").toLowerCase();
	if (val.includes("high") || val === "p1") return "high";
	if (val.includes("med") || val === "p2") return "medium";
	return "low";
}

function el(tag, cls, text, children) {
	const n = document.createElement(tag);
	if (cls) n.className = cls;
	if (text !== undefined && text !== null) n.textContent = text;
	if (children)
		for (const c of children)
			if (c) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
	return n;
}

function btn(cls, text, title, onclick, ariaLabel) {
	const b = el("button", cls, text);
	b.type = "button";
	if (title) b.title = title;
	const cleanText = typeof text === "string" ? text.trim() : "";
	const label = ariaLabel || (cleanText && cleanText !== "✕" ? null : title);
	if (label) b.setAttribute("aria-label", label);
	if (onclick) b.onclick = onclick;
	return b;
}

export async function loadPlannerData() {
	try {
		const [t, r] = await Promise.allSettled([
			apiGet("/api/tasks"),
			apiGet("/api/reminders"),
		]);
		if (t.status === "fulfilled" && t.value?.tasks) plannerData.tasks = t.value.tasks;
		if (r.status === "fulfilled" && r.value?.reminders)
			plannerData.reminders = r.value.reminders;
	} catch (err) {
		console.warn("Lavoro: Could not fetch tools data:", err);
	}
}

export function renderTasksView(callbacks = {}) {
	const container = document.getElementById("tasksListContainer");
	if (!container) return;
	let filtered = plannerData.tasks;
	if (currentTaskFilter === "high")
		filtered = filtered.filter((t) => normalizePriority(t.priority) === "high");
	else if (currentTaskFilter === "medium")
		filtered = filtered.filter((t) => normalizePriority(t.priority) === "medium");
	else if (currentTaskFilter === "completed")
		filtered = filtered.filter((t) => t.status === "done");

	if (!filtered.length) {
		const emptyBtn = btn("btn-secondary", "Create a task", null, () =>
			document.getElementById("taskTitleInput")?.focus(),
		);
		container.replaceChildren(
			el("div", "empty-state-box", null, [
				el("p", null, "No tasks yet. Create one above or ask Lavoro in chat when needed."),
				emptyBtn,
			]),
		);
		return;
	}

	container.replaceChildren(
		...filtered.map((task) => {
			const isDone = task.status === "done";
			const priority = normalizePriority(task.priority);
			const checkBtn = btn(
				"task-checkbox-btn",
				null,
				isDone ? "Mark active" : "Mark complete",
				async () => {
					const nextStatus = isDone ? "todo" : "done";
					task.status = nextStatus;
					renderTasksView(callbacks);
					try {
						const res = await apiPatch(`/api/tasks/${encodeURIComponent(task.id)}`, {
							status: nextStatus,
						});
						if (res.success && res.tasks) plannerData.tasks = res.tasks;
						callbacks.showToast?.(
							nextStatus === "done"
								? "Task marked complete."
								: "Task marked active.",
						);
						renderTasksView(callbacks);
						callbacks.onDataChanged?.();
					} catch {
						callbacks.showToast?.("Could not persist task status.");
					}
				},
				isDone ? "Mark task as active" : "Mark task as complete",
			);
			checkBtn.innerHTML =
				'<svg class="task-checkbox-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';

			const meta = [
				el("span", `priority-pill priority-${priority}`, priority),
				el("span", null, `· Due ${task.due || "today"}`),
			];
			if (task.category) meta.push(el("span", null, `· ${task.category}`));

			const left = el("div", "task-item-left", null, [
				checkBtn,
				el("div", "task-content-block", null, [
					el("div", "task-text-title", task.title || "Untitled task"),
					el("div", "task-meta-row", null, meta),
				]),
			]);

			const actions = el("div", "task-item-actions", null, [
				btn(
					"task-action-btn task-ai-breakdown-btn",
					"✦ Break down",
					"AI Action Breakdown",
					() => callbacks.onAiBreakdown?.(task.title),
					"✦ Break down with AI",
				),
				btn(
					"task-action-btn",
					"Priority",
					"Change task priority",
					async () => {
						const cycle = { high: "medium", medium: "low", low: "high" };
						const nextPriority = cycle[priority];
						task.priority = nextPriority;
						renderTasksView(callbacks);
						try {
							const res = await apiPatch(
								`/api/tasks/${encodeURIComponent(task.id)}`,
								{ priority: nextPriority },
							);
							if (res.success && res.tasks) plannerData.tasks = res.tasks;
							callbacks.showToast?.(`Priority changed to ${nextPriority}.`);
							renderTasksView(callbacks);
							callbacks.onDataChanged?.();
						} catch {
							callbacks.showToast?.("Could not update task priority.");
						}
					},
					"Priority: change level",
				),
				btn(
					"task-action-btn",
					"✕",
					"Delete",
					async () => {
						plannerData.tasks = plannerData.tasks.filter((t) => t.id !== task.id);
						renderTasksView(callbacks);
						try {
							const res = await apiDelete(
								`/api/tasks/${encodeURIComponent(task.id)}`,
							);
							if (res.success && res.tasks) plannerData.tasks = res.tasks;
							callbacks.showToast?.("Task removed.");
							renderTasksView(callbacks);
							callbacks.onDataChanged?.();
						} catch {
							callbacks.showToast?.("Could not delete task.");
						}
					},
					"Delete task",
				),
			]);
			return el(`div`, `task-item-card${isDone ? " completed" : ""}`, null, [
				left,
				actions,
			]);
		}),
	);
}

export async function handleCreateTask(e, callbacks = {}) {
	e.preventDefault();
	const titleInput = document.getElementById("taskTitleInput");
	const title = titleInput?.value?.trim();
	if (!title) return;
	const priority = document.getElementById("taskPriorityInput")?.value || "medium";
	const dueInput = document.getElementById("taskDueInput")?.value?.trim();
	let due;
	if (!dueInput || dueInput.toLowerCase() === "today") {
		due = new Date().toISOString();
	} else if (/^\d{4}-\d{2}-\d{2}$/.test(dueInput)) {
		due = dueInput;
	} else {
		const parsed = new Date(dueInput);
		due = !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : new Date().toISOString();
	}

	try {
		const res = await apiPost("/api/tasks", {
			title,
			priority,
			due,
			category: "workspace",
		});
		plannerData.tasks =
			res.success && res.tasks
				? res.tasks
				: [
						{
							id: `task-${Date.now()}`,
							title,
							priority,
							due,
							status: "todo",
						},
						...plannerData.tasks,
					];
		if (titleInput) titleInput.value = "";
		renderTasksView(callbacks);
		callbacks.onDataChanged?.();
		callbacks.showToast?.("Task added.");
	} catch {
		callbacks.showToast?.("Could not save task to backend.");
	}
}

export function renderRemindersView(callbacks = {}) {
	const container = document.getElementById("remindersListContainer");
	if (!container) return;
	if (!plannerData.reminders.length) {
		container.replaceChildren(
			el("div", "empty-state-box", null, [
				el("p", null, "No reminders yet. Set one above or ask Lavoro in chat."),
			]),
		);
		return;
	}

	container.replaceChildren(
		...plannerData.reminders.map((rem) => {
			const isDone = rem.done;
			const text = el("span", null, rem.title || "");
			if (isDone) {
				text.style.textDecoration = "line-through";
				text.style.color = "var(--text-muted)";
			} else text.style.fontWeight = "500";

			const left = el("div", null, null, [
				el("span", "reminder-time-badge", rem.when || "Alert"),
				text,
			]);
			left.style.cssText = "display: flex; align-items: center; gap: 12px;";

			const right = el("div", null, null, [
				btn(
					"task-action-btn",
					isDone ? "Undone" : "Done",
					isDone ? "Mark reminder active" : "Mark reminder done",
					async () => {
						const nextDone = !rem.done;
						rem.done = nextDone;
						renderRemindersView(callbacks);
						try {
							const res = await apiPatch(
								`/api/reminders/${encodeURIComponent(rem.id)}`,
								{ done: nextDone },
							);
							if (res.success && res.reminders) {
								plannerData.reminders = res.reminders;
							}
							renderRemindersView(callbacks);
							callbacks.onDataChanged?.();
						} catch {
							callbacks.showToast?.("Could not update reminder.");
						}
					},
					isDone ? "Mark reminder active" : "Mark reminder done",
				),
				btn(
					"task-action-btn",
					"✕",
					"Delete",
					async () => {
						plannerData.reminders = plannerData.reminders.filter(
							(r) => r.id !== rem.id,
						);
						renderRemindersView(callbacks);
						try {
							const res = await apiDelete(
								`/api/reminders/${encodeURIComponent(rem.id)}`,
							);
							if (res.success && res.reminders) {
								plannerData.reminders = res.reminders;
							}
							renderRemindersView(callbacks);
							callbacks.onDataChanged?.();
							callbacks.showToast?.("Reminder deleted.");
						} catch {
							callbacks.showToast?.("Could not delete reminder.");
						}
					},
					"Delete reminder",
				),
			]);
			return el("div", `reminder-item-card${isDone ? " completed" : ""}`, null, [
				left,
				right,
			]);
		}),
	);
}

export async function handleCreateReminder(e, callbacks = {}) {
	e.preventDefault();
	const titleInput = document.getElementById("reminderTitleInput");
	const whenInput = document.getElementById("reminderWhenInput");
	const title = titleInput?.value?.trim();
	const when = whenInput?.value?.trim();
	if (!title || !when) return;

	try {
		const res = await apiPost("/api/reminders", { title, when });
		plannerData.reminders =
			res.success && res.reminders
				? res.reminders
				: [
						{ id: `rem-${Date.now()}`, title, when, done: false },
						...plannerData.reminders,
					];
		if (titleInput) titleInput.value = "";
		if (whenInput) whenInput.value = "";
		renderRemindersView(callbacks);
		callbacks.onDataChanged?.();
		callbacks.showToast?.("Reminder scheduled.");
	} catch {
		callbacks.showToast?.("Could not schedule reminder.");
	}
}
