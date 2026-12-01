const { z } = require("zod");
const logger = require("../../config/logger");
const { USER_ROLES } = require("../../shared/constants");

const DEFAULT_TOOL_TIMEOUT_MS = 8000;

const TOOL_SPECS = {
	createTask: {
		description: "Create a workspace task",
		requiredRole: null,
		timeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
		schema: z.object({
			title: z.string().trim().min(1, "Task title is required.").max(200),
			priority: z.enum(["high", "medium", "low"]).default("medium"),
			due: z.string().trim().max(100).optional(),
			category: z.string().trim().max(100).optional(),
		}),
	},
	updateTask: {
		description: "Update a workspace task's status or priority",
		requiredRole: null,
		timeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
		schema: z
			.object({
				taskId: z.string().trim().max(100).optional(),
				titleMatch: z.string().trim().max(200).optional(),
				status: z.enum(["todo", "in-progress", "done"]).optional(),
				priority: z.enum(["high", "medium", "low"]).optional(),
			})
			.refine((d) => Boolean(d.taskId || d.titleMatch), {
				message: "taskId or titleMatch is required.",
			}),
	},
	addReminder: {
		description: "Schedule a reminder",
		requiredRole: null,
		timeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
		schema: z.object({
			title: z.string().trim().min(1, "Reminder title is required.").max(200),
			when: z.string().trim().max(100).optional(),
			time: z.string().trim().max(100).optional(),
		}),
	},
	createDailyPlan: {
		description: "Create a time-blocked daily plan",
		requiredRole: null,
		timeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
		schema: z.object({
			prompt: z.string().trim().max(500).optional(),
		}),
	},
	searchProject: {
		description: "Search local project source files (admin/dev restricted)",
		requiredRole: USER_ROLES.ADMIN,
		requiresProjectToolsFlag: true,
		timeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
		schema: z.object({
			query: z.string().trim().min(1, "Search query is required.").max(200),
		}),
	},
	queryDocuments: {
		description: "Query indexed RAG documents",
		requiredRole: null,
		timeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
		schema: z.object({
			query: z.string().trim().min(1, "Query is required.").max(400),
			limit: z.coerce.number().int().min(1).max(20).default(5),
		}),
	},
	getWorkspaceSummary: {
		description: "Read current tasks, reminders, and plans summary",
		requiredRole: null,
		timeoutMs: DEFAULT_TOOL_TIMEOUT_MS,
		schema: z.object({}),
	},
	searchWeb: {
		description: "Search the live web with SSRF protections",
		requiredRole: null,
		timeoutMs: 12_000,
		schema: z.object({
			query: z.string().trim().min(1, "Search query is required.").max(400),
			maxResults: z.coerce.number().int().min(1).max(10).default(5),
		}),
	},
};

const ALLOWED_TOOLS = new Set(Object.keys(TOOL_SPECS));

function withTimeout(promise, timeoutMs, toolName) {
	let timer;
	const timeoutPromise = new Promise((_, reject) => {
		timer = setTimeout(() => {
			reject(new Error(`Tool "${toolName}" timed out after ${timeoutMs}ms.`));
		}, timeoutMs);
	});
	return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

/**
 * Validates allowlist, permissions, Zod schema, and timeout around tool execution,
 * and writes a structured audit log entry without sensitive content.
 */
async function runControlledTool(name, rawArgs = {}, context = {}, executor) {
	const startedAt = Date.now();

	if (!ALLOWED_TOOLS.has(name)) {
		return {
			success: false,
			tool: name,
			error: `Unknown tool: "${name}"`,
		};
	}

	const spec = TOOL_SPECS[name];

	if (spec.requiresProjectToolsFlag && context.enforcePermissions) {
		const isEnabled =
			process.env.ENABLE_PROJECT_TOOLS !== undefined
				? process.env.ENABLE_PROJECT_TOOLS === "true"
				: process.env.NODE_ENV !== "production";
		if (!isEnabled) {
			return {
				success: false,
				tool: name,
				error: "Project tools are disabled in this environment.",
			};
		}
	}

	if (spec.requiredRole && context.enforcePermissions && context.userRole !== spec.requiredRole) {
		return {
			success: false,
			tool: name,
			error: `Permission denied: "${name}" requires ${spec.requiredRole} role.`,
		};
	}

	const parsed = spec.schema.safeParse(rawArgs || {});
	if (!parsed.success) {
		const issueMsg = parsed.error.issues?.[0]?.message || "Invalid tool arguments.";
		return {
			success: false,
			tool: name,
			error: issueMsg,
		};
	}

	const timeoutMs = Number(context.timeoutMs || spec.timeoutMs || DEFAULT_TOOL_TIMEOUT_MS);

	try {
		const result = await withTimeout(
			Promise.resolve(executor(name, parsed.data, context)),
			timeoutMs,
			name,
		);

		logger.info(
			{
				event: "tool.audit",
				tool: name,
				success: Boolean(result?.success),
				durationMs: Date.now() - startedAt,
				sessionId: context.sessionId || "default-session",
			},
			"Controlled tool executed",
		);

		return result;
	} catch (error) {
		logger.warn(
			{
				event: "tool.audit",
				tool: name,
				success: false,
				durationMs: Date.now() - startedAt,
				err: error.message,
			},
			"Controlled tool failed",
		);

		return {
			success: false,
			tool: name,
			error: error.message || "Tool execution failed.",
		};
	}
}

module.exports = {
	TOOL_SPECS,
	ALLOWED_TOOLS,
	runControlledTool,
};
