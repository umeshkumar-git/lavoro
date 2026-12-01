const { z } = require("zod");

function isValidISODate(val) {
	if (typeof val !== "string") return false;
	const isoRegex =
		/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
	const match = val.match(isoRegex);
	if (!match) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return false;
	const d = new Date(val);
	if (Number.isNaN(d.getTime())) return false;
	if (
		!match[4] &&
		(d.getUTCFullYear() !== year ||
			d.getUTCMonth() + 1 !== month ||
			d.getUTCDate() !== day)
	) {
		return false;
	}
	return true;
}

const loginSchema = z.object({
	email: z.string().trim().email("A valid email is required."),
	password: z.string().min(8, "Password must be at least 8 characters long."),
});

const refreshTokenSchema = z.object({
	refreshToken: z.string().min(10, "Refresh token is required."),
});

const jobSchema = z.object({
	type: z.enum(["daily-summary", "email-digest", "report-generation"]),
	payload: z.record(z.any()).default({}),
});

const profileSchema = z
	.object({
		name: z.string().trim().max(200, "Name must be under 200 characters.").optional(),
		role: z.string().trim().max(200, "Role must be under 200 characters.").optional(),
		timezone: z
			.string()
			.trim()
			.max(200, "Timezone must be under 200 characters.")
			.optional(),
		workingHours: z
			.string()
			.trim()
			.max(200, "Working hours must be under 200 characters.")
			.optional(),
		goal: z.string().trim().max(200, "Goal must be under 200 characters.").optional(),
		preferredSummaryStyle: z
			.string()
			.trim()
			.max(200, "Summary style must be under 200 characters.")
			.optional(),
		focusAreas: z
			.array(
				z.string().trim().max(80, "Each focus area must be under 80 characters."),
			)
			.max(20, "At most 20 focus areas allowed.")
			.optional(),
	})
	.strip();

const taskCreateSchema = z.object({
	title: z
		.string({
			required_error: "Task title is required.",
			invalid_type_error: "Task title is required.",
		})
		.trim()
		.min(1, "Task title is required.")
		.max(200, "Task title must be under 200 characters."),
	priority: z.enum(["high", "medium", "low"]).default("medium"),
	due: z
		.string()
		.trim()
		.refine((val) => isValidISODate(val), {
			message: "Due date must be a valid ISO date (e.g. YYYY-MM-DD or YYYY-MM-DDTHH:mm:ssZ).",
		})
		.optional(),
	category: z.string().trim().max(100).optional(),
	status: z.enum(["todo", "in-progress", "done"]).default("todo"),
});

const reminderCreateSchema = z
	.object({
		title: z
			.string()
			.trim()
			.min(1, "Reminder title is required.")
			.max(200, "Reminder title must be under 200 characters."),
		when: z.string().trim().max(100).optional(),
		time: z.string().trim().max(100).optional(),
	})
	.refine((data) => Boolean(data.when || data.time), {
		message: "A scheduled time (when or time) is required.",
	});

const planCreateSchema = z.object({
	prompt: z
		.string()
		.trim()
		.max(500, "Prompt must be under 500 characters.")
		.default(""),
});

const chatMessageSchema = z.object({
	message: z
		.string({
			required_error: "Message cannot be empty.",
			invalid_type_error: "Message must be a string.",
		})
		.trim()
		.min(1, "Message cannot be empty.")
		.max(2000, "Message must be under 2000 characters."),
	mode: z
		.enum([
			"assistant",
			"briefing",
			"planner",
			"tasks",
			"email",
			"summary",
			"research",
			"knowledge",
			"code",
		])
		.optional(),
	sessionId: z.string().trim().max(100).optional(),
	conversationId: z.string().trim().max(100).optional(),
	webSearch: z.boolean().optional(),
});

const webSearchQuerySchema = z.object({
	query: z
		.string({
			required_error: "Search query is required.",
			invalid_type_error: "Search query must be a string.",
		})
		.trim()
		.min(1, "Search query cannot be empty.")
		.max(400, "Search query must be under 400 characters."),
	maxResults: z.number().int().min(1).max(10).optional(),
	fetchContent: z.boolean().optional(),
});

const conversationCreateSchema = z.object({
	title: z.string().trim().max(200, "Title must be under 200 characters.").optional(),
});

const conversationUpdateSchema = z.object({
	title: z.string().trim().min(1, "Title cannot be empty.").max(200, "Title must be under 200 characters.").optional(),
	isPinned: z.boolean().optional(),
});

const researchCreateSchema = z.object({
	objective: z
		.string({
			required_error: "Research objective is required.",
			invalid_type_error: "Research objective must be a string.",
		})
		.trim()
		.min(3, "Research objective must be at least 3 characters.")
		.max(1000, "Research objective must be under 1000 characters."),
	maxIterations: z.number().int().min(1).max(4).optional(),
	conversationId: z.string().trim().max(100).optional(),
});

const researchContinueSchema = z.object({
	followUp: z
		.string({
			required_error: "Follow-up query is required.",
		})
		.trim()
		.min(2, "Follow-up query must be at least 2 characters.")
		.max(500, "Follow-up query must be under 500 characters."),
});

const memoryCreateSchema = z.object({
	category: z.enum(["preference", "project", "fact"]).default("preference"),
	content: z
		.string({ required_error: "Memory content is required." })
		.trim()
		.min(1, "Memory content cannot be empty.")
		.max(500, "Memory must be under 500 characters."),
	approved: z.boolean().default(true),
});

const memoryUpdateSchema = z.object({
	category: z.enum(["preference", "project", "fact"]).optional(),
	content: z
		.string()
		.trim()
		.min(1, "Memory content cannot be empty.")
		.max(500, "Memory must be under 500 characters.")
		.optional(),
	approved: z.boolean().optional(),
});

const ragUploadSchema = z.object({
	filename: z.string().trim().min(1, "Filename is required.").max(200),
	contentBase64: z.string().min(1, "File content is required."),
	title: z.string().trim().max(200).optional(),
	tags: z.string().trim().max(200).optional(),
});

const taskUpdateSchema = z
	.object({
		title: z.string().trim().min(1, "Task title cannot be empty.").max(200).optional(),
		priority: z.enum(["high", "medium", "low"]).optional(),
		due: z
			.string()
			.trim()
			.refine((val) => isValidISODate(val), {
				message:
					"Due date must be a valid ISO date (e.g. YYYY-MM-DD or YYYY-MM-DDTHH:mm:ssZ).",
			})
			.optional(),
		category: z.string().trim().max(100).optional(),
		status: z.enum(["todo", "in-progress", "done"]).optional(),
	})
	.refine((data) => Object.keys(data).length > 0, {
		message: "At least one task field to update is required.",
	});

const reminderUpdateSchema = z
	.object({
		title: z
			.string()
			.trim()
			.min(1, "Reminder title cannot be empty.")
			.max(200)
			.optional(),
		when: z.string().trim().min(1).max(100).optional(),
		done: z.boolean().optional(),
	})
	.refine((data) => Object.keys(data).length > 0, {
		message: "At least one reminder field to update is required.",
	});

const dailySummarySchema = z.object({
	tasks: z.array(z.any()).default([]),
	notes: z.array(z.string()).default([]),
	goals: z.array(z.string()).default([]),
});

module.exports = {
	isValidISODate,
	loginSchema,
	refreshTokenSchema,
	jobSchema,
	profileSchema,
	taskCreateSchema,
	taskUpdateSchema,
	reminderCreateSchema,
	reminderUpdateSchema,
	planCreateSchema,
	chatMessageSchema,
	webSearchQuerySchema,
	researchCreateSchema,
	researchContinueSchema,
	memoryCreateSchema,
	memoryUpdateSchema,
	ragUploadSchema,
	conversationCreateSchema,
	conversationUpdateSchema,
	dailySummarySchema,
};
