require("dotenv").config();

const path = require("path");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { GoogleGenerativeAI } = require("@google/generative-ai");

const config = require("./config");
const logger = require("./config/logger");
const telemetry = require("./config/telemetry");
const conversationService = require("./services/conversationService");
const { AIOrchestrator } = require("../src/ai/orchestrator");
const { DemoProvider, GeminiProvider } = require("../src/ai/providers");
const { AI_MODES } = require("../src/ai/modes");
const {
	addReminder,
	addTask,
	createDailyPlan,
	deleteReminder,
	deleteTask,
	getPlans,
	getProfile,
	getReminders,
	getTasks,
	resetSession,
	updateProfile,
	updateReminder,
	updateTask,
} = require("./data/store");
const cache = require("./cache/memoryCache");
const db = require("./db");
const { createRequestLogger } = require("./middleware/requestLogger");
const { createRateLimiter, aiRateLimiter } = require("./middleware/rateLimit");
const { validateBody } = require("./middleware/validation");
const { authenticate, optionalAuthenticate, requireRole } = require("./middleware/auth");
const { USER_ROLES } = require("./shared/constants");
const {
	profileSchema,
	taskCreateSchema,
	taskUpdateSchema,
	reminderCreateSchema,
	reminderUpdateSchema,
	planCreateSchema,
	chatMessageSchema,
} = require("./shared/schemas");
const {
	getProjectStructure,
	readProjectFile,
	searchProject,
} = require("./utils/projectScanner");
const apiRoutes = require("./routes");

const app = express();
app.set("trust proxy", 1);
const frontendDir = config.frontendDir;
const projectRoot = config.projectRoot;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3-flash-preview";
const GEMINI_MODEL_FALLBACKS = [
	GEMINI_MODEL,
	"gemini-3-flash-preview",
	"gemini-3.8-flash",
	"gemini-3.5-flash-lite",
	"gemini-3.1-flash-lite",
].filter((modelName, index, models) => models.indexOf(modelName) === index);

const primaryProvider = new GeminiProvider({
	apiKey: process.env.GEMINI_API_KEY,
	modelNames: GEMINI_MODEL_FALLBACKS,
	GoogleGenerativeAI,
});
const fallbackProvider = process.env.NODE_ENV === "production" ? null : new DemoProvider();
const ai = new AIOrchestrator({
	primaryProvider,
	fallbackProvider,
	getProjectStructure: () => getProjectStructure(projectRoot),
});
app.ai = ai;

if (primaryProvider.isConfigured()) {
	logger.info({ model: GEMINI_MODEL }, "Gemini configured.");
} else {
	logger.warn("GEMINI_API_KEY is not set. Lavoro will use demo responses.");
}

const { seedUsers } = require("../../scripts/seed");
if (process.env.NODE_ENV !== "production") {
	seedUsers().catch((error) => {
		logger.error({ error }, "Failed to auto-seed demo accounts");
	});
}

if (!process.env.BENCHMARK_MODE) {
	app.use(createRequestLogger());
}

app.use(
	helmet({
		contentSecurityPolicy: {
			directives: {
				defaultSrc: ["'self'"],
				scriptSrc: ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com"],
				styleSrc: [
					"'self'",
					"'unsafe-inline'",
					"https://fonts.googleapis.com",
					"https://cdnjs.cloudflare.com",
				],
				fontSrc: [
					"'self'",
					"https://fonts.gstatic.com",
					"https://cdnjs.cloudflare.com",
				],
				imgSrc: ["'self'", "data:", "blob:"],
				connectSrc: ["'self'"],
			},
		},
		crossOriginEmbedderPolicy: false,
	}),
);

app.use(
	cors({
		origin(origin, callback) {
			if (!origin) return callback(null, true);

			let parsedOrigin;
			try {
				parsedOrigin = new URL(origin);
			} catch {
				return callback(new Error("Invalid request origin."));
			}

			const isLocal =
				parsedOrigin.hostname === "localhost" ||
				parsedOrigin.hostname === "127.0.0.1";

			if (isLocal || config.allowedOrigins.has(origin)) {
				return callback(null, true);
			}

			return callback(new Error("Origin is not allowed by CORS."));
		},
		methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
		allowedHeaders: ["Content-Type", "X-Session-Id", "Authorization"],
	}),
);
app.use("/api/rag/upload", express.json({ limit: "8mb" }));
app.use(express.json({ limit: "1mb" }));

if (!process.env.BENCHMARK_MODE) {
	const apiMax = process.env.API_RATE_LIMIT_MAX
		? Number(process.env.API_RATE_LIMIT_MAX)
		: 300;
	app.use("/api", createRateLimiter({ windowMs: 60_000, max: apiMax }));
}
app.use("/api", optionalAuthenticate);
app.use("/api", apiRoutes);
app.use(express.static(frontendDir));

const openapiSpec = require("./docs/openapi.json");

app.get("/api/openapi.json", (req, res) => {
	res.json(openapiSpec);
});

app.get("/api/docs", (req, res) => {
	res.send(`<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>Lavoro API Documentation</title>
	<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.11.0/swagger-ui.min.css">
	<style>
		body { margin: 0; background: #0f172a; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
		.swagger-ui .topbar { display: none; }
		.swagger-ui { max-width: 1200px; margin: 0 auto; padding: 24px; }
		.swagger-ui .info .title { color: #f8fafc; }
		.swagger-ui .info p, .swagger-ui .info li { color: #94a3b8; }
	</style>
</head>
<body>
	<div id="swagger-ui"></div>
	<script src="https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.11.0/swagger-ui-bundle.min.js"></script>
	<script>
		SwaggerUIBundle({
			url: '/api/openapi.json',
			dom_id: '#swagger-ui',
			deepLinking: true,
			presets: [SwaggerUIBundle.presets.apis],
			layout: 'BaseLayout'
		});
	</script>
</body>
</html>`);
});

app.get("/api/health", (req, res) => {
	res.json({
		success: true,
		status: "healthy",
		service: "Lavoro: Personal Daily Assistant",
		frontend: "vanilla-html-css-js",
		backend: "express",
		database: db.isConfigured() ? "sqlite" : "in-memory",
		auth: "jwt-rotation",
		model: primaryProvider.isConfigured() ? GEMINI_MODEL : "demo",
		modelFallbacks: primaryProvider.isConfigured() ? GEMINI_MODEL_FALLBACKS : [],
	});
});

app.get("/api/ai/modes", (req, res) => {
	res.json({ success: true, modes: AI_MODES });
});

app.get("/api/profile", (req, res) => {
	res.json({ success: true, profile: getProfile(getSessionId(req)) });
});

app.post("/api/profile", validateBody(profileSchema), (req, res) => {
	try {
		const profile = updateProfile(getSessionId(req), req.body);
		res.json({ success: true, profile });
	} catch (error) {
		sendError(res, error);
	}
});


app.get("/api/tasks", (req, res) => {
	res.json({ success: true, tasks: getTasks(getSessionId(req)) });
});

app.post("/api/tasks", validateBody(taskCreateSchema), async (req, res) => {
	try {
		const sessionId = getSessionId(req);
		const tasks = addTask(sessionId, req.body);
		await cache.del(`dashboard:summary:${sessionId}`);
		res.json({ success: true, tasks });
	} catch (error) {
		sendError(res, error);
	}
});

app.patch("/api/tasks/:id", validateBody(taskUpdateSchema), async (req, res) => {
	try {
		const sessionId = getSessionId(req);
		const tasks = updateTask(sessionId, req.params.id, req.body);
		if (!tasks) {
			return res.status(404).json({ success: false, message: "Task not found." });
		}
		await cache.del(`dashboard:summary:${sessionId}`);
		return res.json({ success: true, tasks });
	} catch (error) {
		return sendError(res, error);
	}
});

app.delete("/api/tasks/:id", async (req, res) => {
	try {
		const sessionId = getSessionId(req);
		const tasks = deleteTask(sessionId, req.params.id);
		if (!tasks) {
			return res.status(404).json({ success: false, message: "Task not found." });
		}
		await cache.del(`dashboard:summary:${sessionId}`);
		return res.json({ success: true, tasks });
	} catch (error) {
		return sendError(res, error);
	}
});

app.get("/api/reminders", (req, res) => {
	res.json({ success: true, reminders: getReminders(getSessionId(req)) });
});

app.post("/api/reminders", validateBody(reminderCreateSchema), async (req, res) => {
	try {
		const sessionId = getSessionId(req);
		const reminders = addReminder(sessionId, req.body);
		await cache.del(`dashboard:summary:${sessionId}`);
		res.json({ success: true, reminders });
	} catch (error) {
		sendError(res, error);
	}
});

app.patch("/api/reminders/:id", validateBody(reminderUpdateSchema), async (req, res) => {
	try {
		const sessionId = getSessionId(req);
		const reminders = updateReminder(sessionId, req.params.id, req.body);
		if (!reminders) {
			return res.status(404).json({ success: false, message: "Reminder not found." });
		}
		await cache.del(`dashboard:summary:${sessionId}`);
		return res.json({ success: true, reminders });
	} catch (error) {
		return sendError(res, error);
	}
});

app.delete("/api/reminders/:id", async (req, res) => {
	try {
		const sessionId = getSessionId(req);
		const reminders = deleteReminder(sessionId, req.params.id);
		if (!reminders) {
			return res.status(404).json({ success: false, message: "Reminder not found." });
		}
		await cache.del(`dashboard:summary:${sessionId}`);
		return res.json({ success: true, reminders });
	} catch (error) {
		return sendError(res, error);
	}
});

app.get("/api/plans", (req, res) => {
	res.json({ success: true, plans: getPlans(getSessionId(req)) });
});

app.post("/api/plans", aiRateLimiter, validateBody(planCreateSchema), async (req, res) => {
	try {
		const sessionId = getSessionId(req);
		const plan = createDailyPlan(sessionId, req.body.prompt || "");
		await cache.del(`dashboard:summary:${sessionId}`);
		res.json({ success: true, plan });
	} catch (error) {
		sendError(res, error);
	}
});

async function handleChatRequest(req, res) {
	const startedAt = Date.now();
	try {
		const sessionId = getSessionId(req);
		const userId = req.user?.id || null;
		let conversationId = req.body?.conversationId;

		if (conversationId) {
			await conversationService.getConversation(conversationId, {
				sessionId,
				userId,
			});
		} else {
			const activeConv = await conversationService.getOrCreateActiveConversation({
				sessionId,
				userId,
			});
			conversationId = activeConv.id;
		}

		const result = await ai.generate({
			...req.body,
			sessionId,
			userId,
			conversationId,
		});

		await conversationService.autoTitleConversation(conversationId, req.body.message);

		if (!process.env.BENCHMARK_MODE) {
			console.log("ai.chat", {
				mode: result.mode,
				model: result.model,
				conversationId,
				latencyMs: result.latencyMs,
				requestLatencyMs: Date.now() - startedAt,
			});
		}

		res.json({
			...result,
			conversationId,
		});
	} catch (error) {
		sendError(res, error);
	}
}

app.post("/api/ai/chat", aiRateLimiter, validateBody(chatMessageSchema), handleChatRequest);
app.post("/api/chat", aiRateLimiter, validateBody(chatMessageSchema), handleChatRequest);

async function handleChatStream(req, res) {
	const startedAt = Date.now();
	const sessionId = getSessionId(req);
	const userId = req.user?.id || null;
	let conversationId = req.body?.conversationId;

	try {
		if (conversationId) {
			await conversationService.getConversation(conversationId, {
				sessionId,
				userId,
			});
		} else {
			const activeConv = await conversationService.getOrCreateActiveConversation({
				sessionId,
				userId,
			});
			conversationId = activeConv.id;
		}
	} catch (error) {
		return sendError(res, error);
	}

	res.writeHead(200, {
		"Content-Type": "text/event-stream; charset=utf-8",
		"Cache-Control": "no-cache, no-transform",
		Connection: "keep-alive",
	});
	if (typeof res.flushHeaders === "function") {
		res.flushHeaders();
	}

	res.write(`event: conversation\ndata: ${JSON.stringify({ conversationId })}\n\n`);

	const abortController = new AbortController();
	const onDisconnect = () => {
		if (!res.writableEnded) {
			abortController.abort();
		}
	};
	req.on("close", onDisconnect);
	res.on("close", onDisconnect);

	let fullResponseText = "";

	try {
		for await (const event of ai.stream({
			...req.body,
			sessionId,
			userId,
			conversationId,
			signal: abortController.signal,
		})) {
			if (abortController.signal.aborted || res.writableEnded) {
				break;
			}

			if (event.type === "chunk" || event.type === "token") {
				fullResponseText += event.text || "";
				res.write(
					`event: token\ndata: ${JSON.stringify({ text: event.text, model: event.model, type: "token", conversationId })}\n\n`,
				);
			} else if (event.type === "search") {
				res.write(`event: search\ndata: ${JSON.stringify({ ...event, conversationId })}\n\n`);
			} else if (event.type === "tool") {
				res.write(`event: tool\ndata: ${JSON.stringify({ ...event, conversationId })}\n\n`);
			} else if (event.type === "done") {
				if (!process.env.BENCHMARK_MODE) {
					console.log("chat.stream done", {
						mode: event.mode,
						model: event.model,
						conversationId,
						latencyMs: event.latencyMs,
						requestLatencyMs: Date.now() - startedAt,
					});
				}
				res.write(`event: done\ndata: ${JSON.stringify({ ...event, conversationId })}\n\n`);
			}
		}

		if (fullResponseText) {
			await conversationService.autoTitleConversation(conversationId, req.body.message);
		}
	} catch (error) {
		if (!abortController.signal.aborted && !res.writableEnded) {
			res.write(
				`event: error\ndata: ${JSON.stringify({
					type: "error",
					error: publicErrorMessage(error),
					message: publicErrorMessage(error),
					conversationId,
				})}\n\n`,
			);
		}
	} finally {
		if (!res.writableEnded) {
			res.end();
		}
	}
}

app.post("/api/ai/stream", aiRateLimiter, validateBody(chatMessageSchema), handleChatStream);
app.post("/api/chat/stream", aiRateLimiter, validateBody(chatMessageSchema), handleChatStream);

function checkProjectToolsEnabled(req, res, next) {
	const isEnabled =
		process.env.ENABLE_PROJECT_TOOLS !== undefined
			? process.env.ENABLE_PROJECT_TOOLS === "true"
			: process.env.NODE_ENV !== "production";

	if (!isEnabled) {
		return res.status(403).json({
			success: false,
			message: "Project tools are disabled in this environment.",
		});
	}
	next();
}

app.post("/api/reset", (req, res) => {
	if (process.env.NODE_ENV === "production") {
		return res.status(403).json({
			success: false,
			message: "Reset endpoint is disabled in production.",
		});
	}
	resetSession(getSessionId(req));
	res.json({ success: true, message: "Conversation reset." });
});

app.get(
	"/api/project/structure",
	checkProjectToolsEnabled,
	authenticate,
	requireRole(USER_ROLES.ADMIN),
	async (req, res) => {
		try {
			res.json({
				success: true,
				project: await getProjectStructure(projectRoot),
			});
		} catch (error) {
			sendError(res, error);
		}
	},
);

app.get(
	"/api/project/file",
	checkProjectToolsEnabled,
	authenticate,
	requireRole(USER_ROLES.ADMIN),
	async (req, res) => {
		try {
			res.json({
				success: true,
				file: await readProjectFile(projectRoot, req.query.path),
			});
		} catch (error) {
			sendError(res, error);
		}
	},
);

app.get(
	"/api/project/search",
	checkProjectToolsEnabled,
	authenticate,
	requireRole(USER_ROLES.ADMIN),
	async (req, res) => {
		try {
			res.json({
				success: true,
				results: await searchProject(projectRoot, req.query.q),
			});
		} catch (error) {
			sendError(res, error);
		}
	},
);

app.get(/.*/, (req, res) => {
	res.sendFile(path.join(frontendDir, "index.html"));
});

app.use((error, req, res, next) => {
	if (res.headersSent) return next(error);
	return sendError(res, error);
});

function getSessionId(req) {
	return (
		req.headers["x-session-id"] || req.body?.sessionId || req.ip || "default-session"
	);
}

function sendError(res, error) {
	const statusCode = error.statusCode || 500;
	if (statusCode >= 500) {
		logger.error({ err: error, statusCode }, "API error");
		telemetry.captureException(error, { statusCode });
	}

	res.status(statusCode).json({
		success: false,
		message: publicErrorMessage(error),
	});
}

function publicErrorMessage(error) {
	if (error.statusCode && error.statusCode < 500) return error.message;
	return "Lavoro is temporarily unavailable. Please try again.";
}

module.exports = app;
