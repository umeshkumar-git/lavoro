const express = require("express");
const { aiRateLimiter } = require("../middleware/rateLimit");
const { validateBody } = require("../middleware/validation");
const {
	researchCreateSchema,
	researchContinueSchema,
} = require("../shared/schemas");
const { researchAgentService } = require("../services/researchAgentService");

const router = express.Router();

function getContext(req) {
	const sessionId =
		req.headers["x-session-id"] || req.body?.sessionId || req.ip || "default-session";
	const userId = req.user?.id || null;
	return { sessionId, userId };
}

router.get("/", (req, res, next) => {
	try {
		const ctx = getContext(req);
		const reports = researchAgentService.listReports(ctx);
		res.json({ success: true, reports });
	} catch (error) {
		next(error);
	}
});

router.post("/", aiRateLimiter, validateBody(researchCreateSchema), async (req, res, next) => {
	try {
		const ctx = getContext(req);
		const report = await researchAgentService.runResearch({
			objective: req.body.objective,
			maxIterations: req.body.maxIterations,
			conversationId: req.body.conversationId || null,
			...ctx,
		});
		res.status(201).json({ success: true, report });
	} catch (error) {
		next(error);
	}
});

router.post("/stream", aiRateLimiter, validateBody(researchCreateSchema), async (req, res) => {
	const ctx = getContext(req);
	res.writeHead(200, {
		"Content-Type": "text/event-stream; charset=utf-8",
		"Cache-Control": "no-cache, no-transform",
		Connection: "keep-alive",
	});
	if (typeof res.flushHeaders === "function") res.flushHeaders();

	try {
		const report = await researchAgentService.runResearch({
			objective: req.body.objective,
			maxIterations: req.body.maxIterations,
			conversationId: req.body.conversationId || null,
			...ctx,
			onProgress: (evt) => {
				if (!res.writableEnded) {
					res.write(`event: progress\ndata: ${JSON.stringify(evt)}\n\n`);
				}
			},
		});
		if (!res.writableEnded) {
			res.write(`event: done\ndata: ${JSON.stringify({ success: true, report })}\n\n`);
		}
	} catch (error) {
		if (!res.writableEnded) {
			res.write(
				`event: error\ndata: ${JSON.stringify({ error: error.message || "Research execution failed." })}\n\n`,
			);
		}
	} finally {
		if (!res.writableEnded) res.end();
	}
});

router.get("/:id", (req, res, next) => {
	try {
		const ctx = getContext(req);
		const report = researchAgentService.getReport(req.params.id, ctx);
		res.json({ success: true, report });
	} catch (error) {
		next(error);
	}
});

router.post("/:id/continue", aiRateLimiter, validateBody(researchContinueSchema), async (req, res, next) => {
	try {
		const ctx = getContext(req);
		const report = await researchAgentService.continueResearch(
			req.params.id,
			req.body.followUp,
			ctx,
		);
		res.json({ success: true, report });
	} catch (error) {
		next(error);
	}
});

router.delete("/:id/sources", (req, res, next) => {
	try {
		const ctx = getContext(req);
		const target = req.body?.url || req.body?.index || req.query.index || req.query.url;
		if (!target) {
			return res.status(400).json({ error: "Source index or URL is required." });
		}
		const report = researchAgentService.removeSource(req.params.id, target, ctx);
		return res.json({ success: true, report });
	} catch (error) {
		return next(error);
	}
});

router.post("/:id/tasks", (req, res, next) => {
	try {
		const ctx = getContext(req);
		const result = researchAgentService.convertToTasks(req.params.id, ctx);
		res.json({ success: true, ...result });
	} catch (error) {
		next(error);
	}
});

router.get("/:id/export", (req, res, next) => {
	try {
		const ctx = getContext(req);
		const format = String(req.query.format || "md").toLowerCase();
		const exported = researchAgentService.exportReport(req.params.id, format, ctx);
		res.setHeader("Content-Type", exported.contentType);
		res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
		res.send(exported.content);
	} catch (error) {
		next(error);
	}
});

router.delete("/:id", (req, res, next) => {
	try {
		const ctx = getContext(req);
		researchAgentService.deleteReport(req.params.id, ctx);
		res.json({ success: true, message: "Research report deleted." });
	} catch (error) {
		next(error);
	}
});

module.exports = router;
