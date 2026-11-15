const PRIORITY_WEIGHTS = {
	high: 1,
	medium: 2,
	low: 3,
};

function normalizePriority(priority) {
	const p = String(priority || "")
		.toLowerCase()
		.trim();
	return PRIORITY_WEIGHTS[p] !== undefined ? p : "medium";
}

function parseDueDate(due) {
	if (!due) return Infinity;
	const timestamp = Date.parse(due);
	return Number.isNaN(timestamp) ? Infinity : timestamp;
}

/**
 * Pure function that orders tasks by:
 * 1. Priority (high -> medium -> low)
 * 2. Due date (earliest -> latest, missing dates last)
 * 3. Stable order
 *
 * @param {Array<Object>} tasks - List of task objects
 * @returns {Array<Object>} New array of sorted tasks
 */
function orderTasksByPriorityAndDueDate(tasks = []) {
	if (!Array.isArray(tasks)) return [];

	return [...tasks].sort((a, b) => {
		const weightA = PRIORITY_WEIGHTS[normalizePriority(a?.priority)];
		const weightB = PRIORITY_WEIGHTS[normalizePriority(b?.priority)];

		if (weightA !== weightB) {
			return weightA - weightB;
		}

		const dueA = parseDueDate(a?.due);
		const dueB = parseDueDate(b?.due);

		if (dueA !== dueB) {
			return dueA - dueB;
		}

		return 0;
	});
}

/**
 * Pure function that constructs an optimized daily planning prompt.
 *
 * @param {Array<Object>} tasks - Tasks for the target user
 * @param {string|Date} [date] - Target plan date (defaults to current date)
 * @returns {string} Formatted prompt string
 */
function buildPlanPrompt(tasks = [], date = new Date()) {
	const formattedDate =
		date instanceof Date
			? date.toISOString().split("T")[0]
			: String(date || new Date().toISOString().split("T")[0]);

	const activeTasks = (Array.isArray(tasks) ? tasks : []).filter(
		(t) => t && t.status !== "done",
	);
	const ordered = orderTasksByPriorityAndDueDate(activeTasks);

	if (!ordered.length) {
		return [
			`Plan my day for ${formattedDate}.`,
			"Scheduled Tasks: None currently tracked.",
			"Guidance: Create a balanced, productive schedule structured around deep work focus blocks, strategic planning, routine communications, and deliberate recovery breaks.",
		].join("\n\n");
	}

	const taskLines = ordered.map((t, idx) => {
		const prio = normalizePriority(t.priority).toUpperCase();
		const dueStr = t.due ? ` (Due: ${t.due})` : "";
		const catStr = t.category ? ` [${t.category}]` : "";
		return `${idx + 1}. [${prio}] ${t.title || "Untitled task"}${dueStr}${catStr}`;
	});

	return [
		`Plan my day for ${formattedDate}.`,
		`Prioritized Tasks (${ordered.length} active):\n${taskLines.join("\n")}`,
		"Guidance: Optimize the day by scheduling high-priority tasks during peak morning deep-work intervals. Protect uninterrupted focus time and allocate realistic buffers for meetings and administrative tasks.",
	].join("\n\n");
}

module.exports = {
	orderTasksByPriorityAndDueDate,
	buildPlanPrompt,
	normalizePriority,
	PRIORITY_WEIGHTS,
};
