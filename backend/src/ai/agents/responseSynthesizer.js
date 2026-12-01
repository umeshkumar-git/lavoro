const { canonicalizeUrl } = require("../../services/searchService");

/**
 * Deduplicates citations, validates response formatting, and attaches agent metadata.
 */
function deduplicateCitations(citations = []) {
	const seen = new Set();
	const clean = [];

	for (const c of citations || []) {
		if (!c?.url) continue;
		const key = canonicalizeUrl(c.url);
		if (seen.has(key)) continue;
		seen.add(key);
		clean.push({
			...c,
			index: clean.length + 1,
		});
	}

	return clean;
}

function synthesizeResponse({
	text = "",
	citations = [],
	tools = [],
	agent = "assistant",
	mode = "assistant",
	model = "demo",
	latencyMs = 0,
	extra = {},
} = {}) {
	const dedupedCitations = deduplicateCitations(citations);
	const cleanText = String(text || "").trim() || "I could not generate a response. Please try again.";

	return {
		success: true,
		message: cleanText,
		tools: Array.isArray(tools) ? tools : [],
		citations: dedupedCitations,
		agent,
		mode,
		model,
		latencyMs,
		...extra,
	};
}

module.exports = {
	deduplicateCitations,
	synthesizeResponse,
};
