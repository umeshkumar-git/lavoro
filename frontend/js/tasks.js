/**
 * Lavoro — Tasks, Reminders & Daily Planner
 * Manages task tracking, reminder scheduling, daily time-blocking,
 * and morning briefing data with safe DOM construction against XSS.
 */

import { apiGet, apiPost } from "./api.js";

export const plannerData = {
	tasks: [],
	reminders: [],
	plans: [],
	calendarEvents: [
		{ time: "09:00 AM", title: "Team Standup", duration: "30 min" },
		{ time: "11:00 AM", title: "Project Review", duration: "1 hour" },
		{ time: "02:00 PM", title: "Client Call", duration: "45 min" },
		{ time: "04:00 PM", title: "Code Review", duration: "30 min" },
	],
	weatherSummary:
		"It's a pleasant 22°C and partly cloudy. Clear skies expected throughout the day!",
	emails: [
		{
			from: "manager@company.com",
			subject: "Q4 Goals Discussion",
			date: "Today, 8:15 AM",
			unread: true,
		},
		{
			from: "design@company.com",
			subject: "Dashboard refresh notes",
			date: "Yesterday",
			unread: true,
		},
	],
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

function btn(cls, text, title, onclick) {
	const b = el("button", cls, text);
	b.type = "button";
	if (title) b.title = title;
	if (onclick) b.onclick = onclick;
	return b;
}

export async function loadPlannerData() {
	try {
		const [t, r, p] = await Promise.allSettled([
			apiGet("/api/tasks"),
			apiGet("/api/reminders"),
			apiGet("/api/plans"),
		]);
		if (t.status === "fulfilled" && t.value?.tasks) plannerData.tasks = t.value.tasks;
		if (r.status === "fulfilled" && r.value?.reminders)
			plannerData.reminders = r.value.reminders;
		if (p.status === "fulfilled" && p.value?.plans) plannerData.plans = p.value.plans;
	} catch (err) {
		console.warn("Lavoro: Could not fetch planner data:", err);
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
				el("p", null, "No tasks match this filter. Tell Lavoro your goals."),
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
				() => {
					task.status = isDone ? "todo" : "done";
					callbacks.showToast?.(
						task.status === "done"
							? "Task marked complete."
							: "Task marked active.",
					);
					renderTasksView(callbacks);
					callbacks.onDataChanged?.();
				},
			);
			checkBtn.innerHTML =
				'<svg class="task-checkbox-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"></polyline></svg>';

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
				),
				btn("task-action-btn", "Priority", null, () => {
					const cycle = { high: "medium", medium: "low", low: "high" };
					task.priority = cycle[priority];
					callbacks.showToast?.(`Priority changed to ${task.priority}.`);
					renderTasksView(callbacks);
					callbacks.onDataChanged?.();
				}),
				btn("task-action-btn", "✕", "Delete", () => {
					plannerData.tasks = plannerData.tasks.filter((t) => t.id !== task.id);
					callbacks.showToast?.("Task removed.");
					renderTasksView(callbacks);
					callbacks.onDataChanged?.();
				}),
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
	const due = document.getElementById("taskDueInput")?.value?.trim() || "Today";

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
				el("p", null, "No reminders scheduled. Set a quick alert above."),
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
				btn("task-action-btn", isDone ? "Undone" : "Done", null, () => {
					rem.done = !rem.done;
					renderRemindersView(callbacks);
					callbacks.onDataChanged?.();
				}),
				btn("task-action-btn", "✕", "Delete", () => {
					plannerData.reminders = plannerData.reminders.filter(
						(r) => r.id !== rem.id,
					);
					renderRemindersView(callbacks);
					callbacks.onDataChanged?.();
					callbacks.showToast?.("Reminder deleted.");
				}),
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

export function renderPlannerView() {
	const timelineEl =
		document.getElementById("plannerTimelineList") ||
		document.getElementById("plannerTimeline");
	if (timelineEl) {
		timelineEl.replaceChildren(
			...plannerData.calendarEvents.map((ev) =>
				el("div", "timeline-item", null, [
					el("span", "timeline-time", ev.time),
					el("div", "timeline-content", null, [
						el("strong", null, ev.title),
						el("span", "timeline-sub", ` (${ev.duration})`),
					]),
				]),
			),
		);
	}
	const focusListEl = document.getElementById("plannerFocusList");
	if (focusListEl) {
		const top = plannerData.tasks
			.filter(
				(t) => normalizePriority(t.priority) === "high" && t.status !== "done",
			)
			.slice(0, 3);
		focusListEl.replaceChildren(
			...(!top.length
				? [el("p", null, "No urgent focus blocks pending.")]
				: top.map((t) =>
						el("div", "focus-item-row", null, [
							el("span", null, `○ ${t.title}`),
							el("span", "priority-pill priority-high", "High"),
						]),
					)),
		);
	}
}

export function renderBriefingView() {
	const dateSub = document.getElementById("briefingDateSubtitle");
	if (dateSub) {
		dateSub.textContent = `Start-of-day executive overview for ${new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" }).format(new Date())}`;
	}
	const weather = document.getElementById("briefingWeatherContent");
	if (weather)
		weather.replaceChildren(el("p", null, `🌤️ ${plannerData.weatherSummary}`));
	const emails =
		document.getElementById("briefingEmailContent") ||
		document.getElementById("briefingEmailsContent");
	if (emails) {
		const unread = plannerData.emails.filter((e) => e.unread);
		emails.replaceChildren(
			...(!unread.length
				? [el("p", null, "No unread urgent messages.")]
				: unread.map((m) =>
						el("div", null, null, [
							el("strong", null, m.subject),
							el("div", null, `From: ${m.from} · ${m.date}`),
						]),
					)),
		);
	}
	const tasks = document.getElementById("briefingTasksContent");
	if (tasks) {
		const high = plannerData.tasks
			.filter(
				(t) => normalizePriority(t.priority) === "high" && t.status !== "done",
			)
			.slice(0, 3);
		tasks.replaceChildren(
			...(!high.length
				? [el("p", null, "All urgent tasks cleared for today.")]
				: high.map((t) =>
						el("div", null, null, [
							el("span", null, `○ ${t.title}`),
							el("span", "priority-pill priority-high", "High"),
						]),
					)),
		);
	}
	const sched = document.getElementById("briefingScheduleContent");
	if (sched) {
		sched.replaceChildren(
			...plannerData.calendarEvents
				.slice(0, 3)
				.map((ev) =>
					el("div", null, null, [
						el("span", null, ev.time),
						el("span", null, ` ${ev.title} (${ev.duration})`),
					]),
				),
		);
	}
}
