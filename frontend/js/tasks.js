/**
 * Lavoro — Tasks, Reminders & Daily Planner
 * Manages task tracking, reminder scheduling, daily time-blocking,
 * and morning briefing data with safe DOM construction against XSS.
 */

import { apiDelete, apiGet, apiPatch, apiPost } from "./api.js";
import { getUserProfile } from "./auth.js";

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
		"24°C, Clear skies (Humidity 58%, Wind 9 km/h). Good conditions for focused work.",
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

export async function fetchLiveWeather() {
	if (typeof window === "undefined" || typeof fetch === "undefined") return;

	try {
		let lat = 22.5726;
		let lon = 88.3639;
		let locationName = "Kolkata";

		const profile = getUserProfile();
		if (profile?.timezone?.includes("New_York")) {
			lat = 40.7128;
			lon = -74.006;
			locationName = "New York";
		} else if (profile?.timezone?.includes("London")) {
			lat = 51.5074;
			lon = -0.1278;
			locationName = "London";
		} else if (profile?.timezone?.includes("Delhi")) {
			lat = 28.6139;
			lon = 77.209;
			locationName = "New Delhi";
		}

		if (navigator.geolocation) {
			try {
				const pos = await new Promise((resolve, reject) => {
					navigator.geolocation.getCurrentPosition(resolve, reject, {
						timeout: 2500,
						maximumAge: 600000,
					});
				});
				lat = pos.coords.latitude;
				lon = pos.coords.longitude;
				locationName = "Current Location";
			} catch {
				/* user opted out or timed out, use timezone default */
			}
		}

		const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m`;
		const res = await fetch(url);
		if (res.ok) {
			const data = await res.json();
			if (data.current) {
				const temp = Math.round(data.current.temperature_2m);
				const hum = data.current.relative_humidity_2m;
				const wind = Math.round(data.current.wind_speed_10m);
				const code = data.current.weather_code;

				let desc = "Clear skies";
				let emoji = "☀️";
				if (code >= 1 && code <= 3) {
					desc = "Partly cloudy";
					emoji = "🌤️";
				} else if (code >= 45 && code <= 48) {
					desc = "Foggy";
					emoji = "🌫️";
				} else if (code >= 51 && code <= 67) {
					desc = "Light rain";
					emoji = "🌧️";
				} else if (code >= 71) {
					desc = "Overcast";
					emoji = "☁️";
				}

				plannerData.weatherSummary = `${emoji} ${temp}°C, ${desc} in ${locationName} (Humidity ${hum}%, Wind ${wind} km/h). Ideal environment for deep work.`;
			}
		}
	} catch {
		/* ignore live weather errors */
	}
}

export function addFocusBlockForTask(taskTitle) {
	const now = new Date();
	now.setMinutes(now.getMinutes() + 15);
	const hours = now.getHours();
	const mins = now.getMinutes() < 30 ? "00" : "30";
	const formattedHour = hours % 12 || 12;
	const meridian = hours >= 12 ? "PM" : "AM";
	const timeStr = `${String(formattedHour).padStart(2, "0")}:${mins} ${meridian}`;

	plannerData.calendarEvents.push({
		time: timeStr,
		title: `🎯 Focus: ${taskTitle}`,
		duration: "45 min",
	});
}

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
		const [t, r, p] = await Promise.allSettled([
			apiGet("/api/tasks"),
			apiGet("/api/reminders"),
			apiGet("/api/plans"),
			fetchLiveWeather(),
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
	const summaryBar = document.getElementById("eisenhowerSummaryBar");
	if (summaryBar) {
		const active = plannerData.tasks.filter((t) => t.status !== "done");
		const doFirst = active.filter((t) => normalizePriority(t.priority) === "high").length;
		const schedule = active.filter((t) => normalizePriority(t.priority) === "medium").length;
		const defer = active.filter((t) => normalizePriority(t.priority) === "low").length;
		const doneCount = plannerData.tasks.filter((t) => t.status === "done").length;

		summaryBar.replaceChildren(
			el("div", "eisenhower-pill eisenhower-high", `Do First: ${doFirst}`),
			el("div", "eisenhower-pill eisenhower-med", `Schedule: ${schedule}`),
			el("div", "eisenhower-pill eisenhower-low", `Defer: ${defer}`),
			el("div", "eisenhower-pill eisenhower-done", `Completed: ${doneCount}`),
		);
	}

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

function getEventTiming(timeStr) {
	const match = String(timeStr).match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
	if (!match) return { label: "Scheduled", isNow: false, isPast: false };
	let hour = parseInt(match[1], 10);
	const minute = parseInt(match[2], 10);
	const meridian = (match[3] || "").toUpperCase();
	if (meridian === "PM" && hour < 12) hour += 12;
	if (meridian === "AM" && hour === 12) hour = 0;

	const now = new Date();
	const curMins = now.getHours() * 60 + now.getMinutes();
	const evMins = hour * 60 + minute;
	const diff = evMins - curMins;

	if (diff < -50) return { label: "Completed", isNow: false, isPast: true };
	if (diff <= 15 && diff >= -50)
		return { label: "Happening Now", isNow: true, isPast: false };
	if (diff > 0 && diff <= 90)
		return { label: `In ${diff}m`, isNow: false, isPast: false };
	return { label: "Upcoming", isNow: false, isPast: false };
}

export function renderPlannerView(callbacks = {}) {
	const timelineEl =
		document.getElementById("plannerTimelineList") ||
		document.getElementById("plannerTimeline");
	if (timelineEl) {
		timelineEl.replaceChildren(
			...plannerData.calendarEvents.map((ev) => {
				const timing = getEventTiming(ev.time);
				const isFocus =
					ev.title.toLowerCase().includes("focus") ||
					ev.title.toLowerCase().includes("deep work");
				return el(
					"div",
					`timeline-block${isFocus ? " focus-block" : ""}${timing.isNow ? " current-block" : ""}`,
					null,
					[
						el("span", "timeline-time", ev.time),
						el("div", "timeline-details", null, [
							el("div", "timeline-title", null, [
								document.createTextNode(ev.title),
								el(
									"span",
									`badge-subtle ${timing.isNow ? "badge-active" : ""}`,
									` · ${timing.label}`,
								),
							]),
							el(
								"div",
								"timeline-subtitle",
								`Duration: ${ev.duration || "45 min"} · Scheduled block`,
							),
						]),
					],
				);
			}),
		);
	}

	const currentGoal = document.getElementById("plannerCurrentGoal");
	if (currentGoal) {
		const profile = getUserProfile();
		if (profile?.goal) currentGoal.textContent = profile.goal;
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
				: top.map((t) => {
						const blockBtn = btn(
							"task-action-btn",
							"✦ Schedule Block",
							"Schedule 45m deep work block",
							() => {
								addFocusBlockForTask(t.title);
								callbacks.showToast?.(
									`Scheduled focus interval for "${t.title}".`,
								);
								renderPlannerView(callbacks);
							},
						);
						return el("div", "focus-mini-card", null, [
							el("div", null, null, [
								el("strong", null, t.title),
								el("span", "priority-pill priority-high", "High"),
							]),
							el("div", null, null, [blockBtn]),
						]);
					})),
		);
	}
}

export function renderBriefingView(callbacks = {}) {
	const dateSub = document.getElementById("briefingDateSubtitle");
	if (dateSub) {
		dateSub.textContent = `Start-of-day executive overview for ${new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" }).format(new Date())}`;
	}
	const goalHeadline = document.getElementById("briefingGoalHeadline");
	if (goalHeadline) {
		const profile = getUserProfile();
		if (profile?.goal) goalHeadline.textContent = profile.goal;
	}
	const pulseEl = document.getElementById("briefingPulseContent");
	if (pulseEl) {
		const total = plannerData.tasks.length;
		const done = plannerData.tasks.filter((t) => t.status === "done").length;
		const urgent = plannerData.tasks.filter(
			(t) => normalizePriority(t.priority) === "high" && t.status !== "done",
		).length;
		const rate = total ? Math.round((done / total) * 100) : 0;
		pulseEl.replaceChildren(
			el("span", "meta-badge", `Completion: ${rate}% (${done}/${total})`),
			el("span", "meta-badge", `Do First: ${urgent} urgent`),
			el(
				"span",
				"meta-badge",
				`Upcoming Alerts: ${plannerData.reminders.filter((r) => !r.done).length}`,
			),
		);
	}
	const weather = document.getElementById("briefingWeatherContent");
	if (weather) weather.replaceChildren(el("p", null, plannerData.weatherSummary));

	const emails =
		document.getElementById("briefingEmailContent") ||
		document.getElementById("briefingEmailsContent");
	if (emails) {
		const unread = plannerData.emails.filter((e) => e.unread);
		emails.replaceChildren(
			...(!unread.length
				? [el("p", null, "No unread urgent messages. Inbox zero achieved!")]
				: unread.map((m) => {
						const replyBtn = btn(
							"task-action-btn",
							"✦ Reply with AI",
							"Draft AI response",
							() => {
								callbacks.onAiReply?.(m.from, m.subject);
							},
						);
						const taskBtn = btn(
							"task-action-btn",
							"+ Add Task",
							"Convert email to task",
							async () => {
								try {
									const res = await apiPost("/api/tasks", {
										title: `Follow up with ${m.from}: ${m.subject}`,
										priority: "high",
										due: new Date().toISOString().slice(0, 10),
										category: "email",
									});
									if (res.tasks) plannerData.tasks = res.tasks;
									callbacks.showToast?.(
										"Created task from incoming email.",
									);
									callbacks.onDataChanged?.();
								} catch {
									callbacks.showToast?.("Could not add task.");
								}
							},
						);
						const readBtn = btn(
							"task-action-btn",
							"✓ Read",
							"Mark as read",
							() => {
								m.unread = false;
								callbacks.showToast?.("Marked as read.");
								renderBriefingView(callbacks);
								callbacks.onDataChanged?.();
							},
						);
						return el("div", "briefing-email-card", null, [
							el("div", null, null, [
								el("strong", null, m.subject),
								el(
									"div",
									"briefing-email-meta",
									`From: ${m.from} · ${m.date}`,
								),
							]),
							el("div", "briefing-email-actions", null, [
								replyBtn,
								taskBtn,
								readBtn,
							]),
						]);
					})),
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
				: high.map((t) => {
						const breakdownBtn = btn(
							"task-action-btn",
							"✦ Break down",
							"AI Subtask Breakdown",
							() => callbacks.onAiBreakdown?.(t.title),
						);
						return el("div", "briefing-task-row", null, [
							el("span", null, `○ ${t.title}`),
							el("span", "priority-pill priority-high", "High"),
							breakdownBtn,
						]);
					})),
		);
	}

	const sched = document.getElementById("briefingScheduleContent");
	if (sched) {
		sched.replaceChildren(
			...plannerData.calendarEvents.slice(0, 4).map((ev) => {
				const timing = getEventTiming(ev.time);
				return el("div", "briefing-sched-row", null, [
					el("strong", null, ev.time),
					el("span", null, ` ${ev.title} (${ev.duration})`),
					el(
						"span",
						`badge-subtle ${timing.isNow ? "badge-active" : ""}`,
						timing.label,
					),
				]);
			}),
		);
	}
}
