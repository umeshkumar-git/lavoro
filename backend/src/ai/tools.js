const {
	addTask,
	updateTask,
	addReminder,
	createDailyPlan,
	getTasks,
	getReminders,
	getPlans,
} = require("../data/store");
const { searchProject } = require("../utils/projectScanner");
const { queryDocuments } = require("../services/ragService");
const { searchService } = require("../services/searchService");
const { runControlledTool } = require("./agents/toolRegistry");

const TOOL_DECLARATIONS = [
	{
		name: "createTask",
		description:
			"Creates a new task or to-do item in the user's workspace with priority and due date.",
		parameters: {
			type: "object",
			properties: {
				title: {
					type: "string",
					description: "The action title or description of the task.",
				},
				priority: {
					type: "string",
					description: "Task priority level: high, medium, or low.",
					enum: ["high", "medium", "low"],
				},
				due: {
					type: "string",
					description:
						"When the task is due (e.g., 'today', 'tomorrow', 'Friday').",
				},
				category: {
					type: "string",
					description:
						"Category of the task (e.g., 'planning', 'deliverable', 'meeting', 'review').",
				},
			},
			required: ["title"],
		},
	},
	{
		name: "updateTask",
		description:
			"Updates an existing task's status (todo, in-progress, done) or priority by task ID or matching title.",
		parameters: {
			type: "object",
			properties: {
				taskId: {
					type: "string",
					description: "Exact task ID to update.",
				},
				titleMatch: {
					type: "string",
					description: "Title substring to locate the matching task.",
				},
				status: {
					type: "string",
					enum: ["todo", "in-progress", "done"],
				},
				priority: {
					type: "string",
					enum: ["high", "medium", "low"],
				},
			},
		},
	},
	{
		name: "addReminder",
		description:
			"Sets a scheduled reminder or alert for the user at a specified time.",
		parameters: {
			type: "object",
			properties: {
				title: {
					type: "string",
					description: "The reminder text or action to be remembered.",
				},
				when: {
					type: "string",
					description:
						"When the reminder should trigger (e.g., 'today 18:00', 'tomorrow 09:00', '3pm').",
				},
			},
			required: ["title"],
		},
	},
	{
		name: "createDailyPlan",
		description:
			"Generates a structured, time-blocked daily plan based on the user's active tasks, calendar events, and goals.",
		parameters: {
			type: "object",
			properties: {
				prompt: {
					type: "string",
					description:
						"Specific focus, priorities, or instructions for the plan.",
				},
			},
		},
	},
	{
		name: "searchProject",
		description:
			"Searches the local project workspace and source code for keywords, filenames, or functions.",
		parameters: {
			type: "object",
			properties: {
				query: {
					type: "string",
					description: "Keywords or code patterns to search for.",
				},
			},
			required: ["query"],
		},
	},
	{
		name: "queryDocuments",
		description:
			"Searches the indexed knowledge base and notes (RAG) for relevant documents and historical context.",
		parameters: {
			type: "object",
			properties: {
				query: {
					type: "string",
					description: "The search query to match against indexed documents.",
				},
				limit: {
					type: "integer",
					description:
						"Maximum number of relevant documents to return (default: 5).",
				},
			},
			required: ["query"],
		},
	},
	{
		name: "getWorkspaceSummary",
		description:
			"Retrieves current active tasks, upcoming reminders, and recent daily plans from the user's workspace.",
		parameters: {
			type: "object",
			properties: {},
		},
	},
	{
		name: "searchWeb",
		description:
			"Searches the live web for current events, recent developments, pricing, documentation, or external facts with source citations.",
		parameters: {
			type: "object",
			properties: {
				query: {
					type: "string",
					description: "Focused web search query.",
				},
				maxResults: {
					type: "integer",
					description: "Maximum number of verified sources to return (default: 5).",
				},
			},
			required: ["query"],
		},
	},
];

/**
 * Executes a tool call safely against the workspace context.
 */
async function executeVerifiedTool(name, args = {}, context = {}) {
	const sessionId = context.sessionId || "default-session";
	const projectRoot = context.projectRoot || process.cwd();

	switch (name) {
		case "createTask": {
			const title = String(args.title || "").trim();
			const tasks = addTask(sessionId, {
				title,
				priority: args.priority || "medium",
				due: args.due || "today",
				category: args.category || "general",
			});
			const created = tasks[0];
			return {
				success: true,
				tool: name,
				message: `Task added: "${created.title}" [Priority: ${created.priority}]`,
				result: created,
			};
		}

		case "updateTask": {
			const currentTasks = getTasks(sessionId);
			let target = null;
			if (args.taskId) {
				target = currentTasks.find((t) => t.id === args.taskId) || null;
			} else if (args.titleMatch) {
				const needle = String(args.titleMatch).trim().toLowerCase();
				target =
					currentTasks.find((t) =>
						String(t.title || "")
							.toLowerCase()
							.includes(needle),
					) || null;
			}
			if (!target) {
				return {
					success: false,
					tool: name,
					error: "No matching task found in workspace.",
				};
			}
			const updatedList = updateTask(sessionId, target.id, {
				status: args.status,
				priority: args.priority,
			});
			const updated = updatedList?.find((t) => t.id === target.id) || target;
			return {
				success: true,
				tool: name,
				message: `Task updated: "${updated.title}" [status: ${updated.status}, priority: ${updated.priority}]`,
				result: updated,
			};
		}

		case "addReminder": {
			const title = String(args.title || "").trim();
			const reminders = addReminder(sessionId, {
				title,
				when: args.when || args.time || "today 18:00",
			});
			const created = reminders[0];
			return {
				success: true,
				tool: name,
				message: `Reminder set: "${created.title}" for ${created.when}`,
				result: created,
			};
		}

		case "createDailyPlan": {
			const plan = createDailyPlan(sessionId, args.prompt || "");
			return {
				success: true,
				tool: name,
				message: `Daily plan created: ${plan.summary}`,
				result: plan,
			};
		}

		case "searchProject": {
			const query = String(args.query || "").trim();
			const matches = await searchProject(projectRoot, query);
			return {
				success: true,
				tool: name,
				message: `Found ${matches.length} matches for "${query}".`,
				result: matches.slice(0, 15),
			};
		}

		case "queryDocuments": {
			const query = String(args.query || "").trim();
			const results = await queryDocuments(query, Number(args.limit) || 5, {
				sessionId,
				userId: context.userId || null,
			});
			return {
				success: true,
				tool: name,
				message:
					results.length > 0
						? `Retrieved ${results.length} matching document section(s) from the knowledge base.`
						: `No sufficiently relevant documents were found in the knowledge base for "${query}".`,
				result: results,
			};
		}

		case "getWorkspaceSummary": {
			const tasks = getTasks(sessionId).filter((t) => t.status !== "done");
			const reminders = getReminders(sessionId).filter((r) => !r.done);
			const plans = getPlans(sessionId);
			return {
				success: true,
				tool: name,
				message: `Workspace contains ${tasks.length} active tasks and ${reminders.length} reminders.`,
				result: {
					activeTasks: tasks.slice(0, 8),
					reminders: reminders.slice(0, 5),
					latestPlan: plans[0] || null,
				},
			};
		}

		case "searchWeb": {
			const query = String(args.query || "").trim();
			const webResult = await searchService.executeWebSearch(query, {
				maxResults: Number(args.maxResults) || 5,
				webSearch: true,
				fetchContent: true,
			});
			if (!webResult.success && webResult.citations.length === 0) {
				return {
					success: false,
					tool: name,
					error: webResult.limitation || "Web search failed or returned no verified results.",
					message: webResult.limitation || "Web search failed.",
					statusCode: webResult.statusCode || 503,
					result: [],
				};
			}
			return {
				success: true,
				tool: name,
				message: `Consulted ${webResult.citations.length} web sources for "${query}".`,
				provider: webResult.provider,
				isDemo: webResult.isDemo,
				result: webResult.citations,
			};
		}

		default:
			return {
				success: false,
				tool: name,
				error: `Unknown tool: "${name}"`,
			};
	}
}

/**
 * Executes a tool call safely through the controlled registry (allowlist, Zod validation, permissions, timeout, audit).
 */
async function executeTool(name, args = {}, context = {}) {
	return runControlledTool(name, args, context, executeVerifiedTool);
}

/**
 * Returns a human-friendly notification message for a tool execution.
 */
function formatToolMessage(name, result) {
	if (!result || !result.success) {
		return `⚠️ Tool ${name} failed: ${result?.error || "Unknown error"}`;
	}
	return result.message || `Executed tool ${name}.`;
}

module.exports = {
	TOOL_DECLARATIONS,
	executeTool,
	formatToolMessage,
};
