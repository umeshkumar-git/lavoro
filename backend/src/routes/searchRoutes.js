const express = require("express");
const { aiRateLimiter } = require("../middleware/rateLimit");
const { validateBody } = require("../middleware/validation");
const { webSearchQuerySchema } = require("../shared/schemas");
const { searchService } = require("../services/searchService");

const router = express.Router();

router.get("/status", (req, res) => {
	res.json({
		success: true,
		...searchService.getStatus(),
	});
});

router.post("/", aiRateLimiter, validateBody(webSearchQuerySchema), async (req, res, next) => {
	try {
		const result = await searchService.executeWebSearch(req.body.query, {
			maxResults: req.body.maxResults,
			fetchContent: req.body.fetchContent,
			webSearch: true,
		});
		res.json(result);
	} catch (error) {
		next(error);
	}
});

module.exports = router;
