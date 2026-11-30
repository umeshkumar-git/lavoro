const express = require("express");
const conversationService = require("../services/conversationService");
const { conversationCreateSchema, conversationUpdateSchema } = require("../shared/schemas");
const { validateBody } = require("../middleware/validation");

const router = express.Router();

function getContext(req) {
	const sessionId = req.headers["x-session-id"] || req.body?.sessionId || req.ip || "default-session";
	const userId = req.user?.id || null;
	return { sessionId, userId };
}

// List all conversations for the active user/session
router.get("/", async (req, res, next) => {
	try {
		const { sessionId, userId } = getContext(req);
		const conversations = await conversationService.listConversations({ sessionId, userId });
		const messages =
			conversations.length > 0
				? await conversationService.getMessages(conversations[0].id, { sessionId, userId })
				: [];
		res.json({ success: true, conversations, messages });
	} catch (error) {
		next(error);
	}
});

// Create a new conversation
router.post("/", validateBody(conversationCreateSchema), async (req, res, next) => {
	try {
		const { sessionId, userId } = getContext(req);
		const conversation = await conversationService.createConversation({
			sessionId,
			userId,
			title: req.body.title || "New Conversation",
		});
		res.status(201).json({ success: true, conversation });
	} catch (error) {
		next(error);
	}
});

// Get a single conversation by ID
router.get("/:id", async (req, res, next) => {
	try {
		const { sessionId, userId } = getContext(req);
		const conversation = await conversationService.getConversation(req.params.id, { sessionId, userId });
		res.json({ success: true, conversation });
	} catch (error) {
		next(error);
	}
});

// Update conversation title or pin status
router.patch("/:id", validateBody(conversationUpdateSchema), async (req, res, next) => {
	try {
		const { sessionId, userId } = getContext(req);
		const conversation = await conversationService.updateConversation(req.params.id, {
			sessionId,
			userId,
			title: req.body.title,
			isPinned: req.body.isPinned,
		});
		res.json({ success: true, conversation });
	} catch (error) {
		next(error);
	}
});

// Delete conversation
router.delete("/:id", async (req, res, next) => {
	try {
		const { sessionId, userId } = getContext(req);
		await conversationService.deleteConversation(req.params.id, { sessionId, userId });
		res.json({ success: true, message: "Conversation deleted successfully." });
	} catch (error) {
		next(error);
	}
});

// Get messages for a specific conversation
router.get("/:id/messages", async (req, res, next) => {
	try {
		const { sessionId, userId } = getContext(req);
		const messages = await conversationService.getMessages(req.params.id, { sessionId, userId });
		res.json({ success: true, messages });
	} catch (error) {
		next(error);
	}
});

module.exports = router;
