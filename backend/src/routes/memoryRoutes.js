const express = require("express");
const { validateBody } = require("../middleware/validation");
const { memoryCreateSchema, memoryUpdateSchema } = require("../shared/schemas");
const memoryService = require("../services/memoryService");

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
		const memories = memoryService.listMemories(ctx);
		res.json({ success: true, memories });
	} catch (error) {
		next(error);
	}
});

router.post("/", validateBody(memoryCreateSchema), (req, res, next) => {
	try {
		const ctx = getContext(req);
		const memory = memoryService.createMemory({
			...ctx,
			category: req.body.category,
			content: req.body.content,
			approved: req.body.approved,
		});
		res.status(201).json({ success: true, memory });
	} catch (error) {
		next(error);
	}
});

router.patch("/:id", validateBody(memoryUpdateSchema), (req, res, next) => {
	try {
		const ctx = getContext(req);
		const memory = memoryService.updateMemory(req.params.id, {
			...ctx,
			content: req.body.content,
			approved: req.body.approved,
			category: req.body.category,
		});
		res.json({ success: true, memory });
	} catch (error) {
		next(error);
	}
});

router.delete("/:id", (req, res, next) => {
	try {
		const ctx = getContext(req);
		memoryService.deleteMemory(req.params.id, ctx);
		res.json({ success: true, message: "Memory deleted." });
	} catch (error) {
		next(error);
	}
});

router.delete("/", (req, res, next) => {
	try {
		const ctx = getContext(req);
		memoryService.clearMemories(ctx);
		res.json({ success: true, message: "Memories cleared." });
	} catch (error) {
		next(error);
	}
});

module.exports = router;
