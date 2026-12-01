const {
	getProfile,
	getTasks,
	getReminders,
	getPlans,
	getConversation,
} = require("../data/store");
const cache = require("../cache/memoryCache");

async function buildDashboardMetrics(sessionId = "default-session") {
	const profile = getProfile(sessionId);
	const tasks = getTasks(sessionId);
	const reminders = getReminders(sessionId);
	const plans = getPlans(sessionId);
	const conversations = getConversation(sessionId);

	const activeTasks = tasks.filter((task) => task.status !== "done");
	const completedTasks = tasks.filter((task) => task.status === "done");
	const upcomingReminders = reminders.filter((reminder) => !reminder.done);

	const eisenhower = {
		doNow: activeTasks.filter((t) => t.priority === "high").length,
		schedule: activeTasks.filter((t) => t.priority === "medium").length,
		defer: activeTasks.filter((t) => t.priority === "low").length,
		completed: completedTasks.length,
	};

	const suggestions = [];
	const topUrgent = activeTasks.find((t) => t.priority === "high");
	if (topUrgent) {
		suggestions.push(`Prioritize high-impact task first: "${topUrgent.title}".`);
	} else if (activeTasks.length > 0) {
		suggestions.push(
			`Schedule deep work for "${activeTasks[0].title}" to keep momentum.`,
		);
	} else {
		suggestions.push("All tasks cleared — review upcoming goals or add next priorities.");
	}
	if (plans.length === 0 && activeTasks.length > 0) {
		suggestions.push("Generate a time-blocked daily plan for your active backlog.");
	}
	if (upcomingReminders.length > 0) {
		suggestions.push(
			`${upcomingReminders.length} upcoming reminder${upcomingReminders.length === 1 ? "" : "s"} active.`,
		);
	}

	return {
		totalTasks: tasks.length,
		activeTasks: activeTasks.length,
		completedTasks: completedTasks.length,
		completionRate: tasks.length
			? Math.round((completedTasks.length / tasks.length) * 100)
			: 0,
		totalReminders: reminders.length,
		upcomingReminders: upcomingReminders.length,
		totalPlans: plans.length,
		totalMessages: conversations.length,
		currentFocus: profile.goal || "Deliver a productive day.",
		taskBreakdown: {
			high: tasks.filter((task) => task.priority === "high").length,
			medium: tasks.filter((task) => task.priority === "medium").length,
			low: tasks.filter((task) => task.priority === "low").length,
		},
		eisenhower,
		suggestions,
		updatedAt: new Date().toISOString(),
	};
}

async function getDashboardSummary(sessionId) {
	const cacheKey = `dashboard:summary:${sessionId}`;
	const cached = await cache.get(cacheKey);
	if (cached) {
		return { success: true, metrics: cached, cached: true };
	}

	const metrics = await buildDashboardMetrics(sessionId);
	await cache.set(cacheKey, metrics, 300);
	return { success: true, metrics, cached: false };
}

module.exports = {
	buildDashboardMetrics,
	getDashboardSummary,
};
