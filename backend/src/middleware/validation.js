function validateBody(schema) {
	return (req, res, next) => {
		const result = schema.safeParse(req.body || {});
		if (!result.success) {
			const firstIssue = result.error.issues[0];
			const message = firstIssue?.message || "Invalid request payload.";
			const formattedIssues = result.error.issues.map((issue) => ({
				field: issue.path.join("."),
				message: issue.message,
			}));
			return res.status(400).json({
				success: false,
				error: message,
				message,
				details: formattedIssues,
				errors: formattedIssues,
			});
		}

		req.body = result.data;
		return next();
	};
}

module.exports = {
	validateBody,
};
