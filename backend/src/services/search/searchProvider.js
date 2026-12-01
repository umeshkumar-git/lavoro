/**
 * Abstract base interface and normalization helpers for web search providers.
 */

function extractDomain(rawUrl) {
	try {
		const parsed = new URL(rawUrl);
		return parsed.hostname.replace(/^www\./i, "").toLowerCase();
	} catch {
		return "";
	}
}

function isSafeHttpUrl(rawUrl) {
	try {
		const parsed = new URL(rawUrl);
		return parsed.protocol === "https:" || parsed.protocol === "http:";
	} catch {
		return false;
	}
}

function normalizeSearchResult(item = {}, providerName = "unknown") {
	const url = String(item.url || "").trim();
	if (!isSafeHttpUrl(url)) return null;

	const domain = item.domain || extractDomain(url);
	return {
		title: String(item.title || domain || "Untitled Source").trim().slice(0, 240),
		url,
		domain,
		siteName: String(item.siteName || domain).trim().slice(0, 120),
		snippet: String(item.snippet || item.content || "").trim().slice(0, 1000),
		publishedAt: item.publishedAt ? String(item.publishedAt).trim() : null,
		score: typeof item.score === "number" ? item.score : 0.5,
		provider: providerName,
	};
}

class SearchProvider {
	constructor(name) {
		this.name = name;
	}

	isConfigured() {
		return false;
	}

	async search(_query, _options = {}) {
		throw new Error(`SearchProvider.search() not implemented for ${this.name}`);
	}
}

/**
 * Normalizes transport/timeout errors from fetch calls without leaking URL query secrets.
 */
function normalizeFetchError(err, providerLabel = "Web search") {
	if (err?.statusCode) return err;
	const msg = String(err?.message || "").toLowerCase();
	if (err?.name === "AbortError" || msg.includes("timeout") || msg.includes("timed out")) {
		const timeoutErr = new Error(`${providerLabel} search timed out.`);
		timeoutErr.statusCode = 504;
		return timeoutErr;
	}
	const netErr = new Error(`${providerLabel} network request failed.`);
	netErr.statusCode = 503;
	return netErr;
}

module.exports = {
	SearchProvider,
	extractDomain,
	isSafeHttpUrl,
	normalizeSearchResult,
	normalizeFetchError,
};
