const {
	SearchProvider,
	normalizeSearchResult,
	normalizeFetchError,
} = require("./searchProvider");

class TavilySearchAdapter extends SearchProvider {
	constructor({ apiKey, fetchImpl, timeoutMs = 8000 } = {}) {
		super("tavily");
		this.apiKey = apiKey || process.env.TAVILY_API_KEY || "";
		this.fetchImpl = fetchImpl || globalThis.fetch;
		this.timeoutMs = timeoutMs;
	}

	isConfigured() {
		return Boolean(this.apiKey && !this.apiKey.startsWith("your_"));
	}

	async search(query, options = {}) {
		if (!this.isConfigured()) {
			const err = new Error("Tavily search API key is not configured.");
			err.statusCode = 401;
			throw err;
		}

		const limit = Math.min(Number(options.limit || 5), 10);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(new Error("Tavily search timeout")), this.timeoutMs);

		try {
			const response = await this.fetchImpl("https://api.tavily.com/search", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					api_key: this.apiKey,
					query: String(query || "").slice(0, 400),
					max_results: limit,
					search_depth: options.depth === "advanced" ? "advanced" : "basic",
					include_answer: false,
				}),
				signal: controller.signal,
			});

			if (!response.ok) {
				const err = new Error(`Tavily search returned HTTP ${response.status}`);
				err.statusCode = response.status === 401 || response.status === 403 ? 401 : response.status;
				throw err;
			}

			let data;
			try {
				data = await response.json();
			} catch (jsonErr) {
				if (controller.signal.aborted) {
					throw normalizeFetchError(jsonErr, "Tavily");
				}
				const err = new Error("Tavily search returned invalid JSON response.");
				err.statusCode = 502;
				throw err;
			}
			if (!data || typeof data !== "object" || !Array.isArray(data.results)) {
				const err = new Error("Tavily search returned an unexpected payload structure.");
				err.statusCode = 502;
				throw err;
			}
			const results = data.results
				.map((item) =>
					normalizeSearchResult(
						{
							title: item.title,
							url: item.url,
							snippet: item.content,
							publishedAt: item.published_date || null,
							score: typeof item.score === "number" ? item.score : 0.7,
						},
						this.name,
					),
				)
				.filter(Boolean)
				.slice(0, limit);

			return {
				provider: this.name,
				isDemo: false,
				results,
			};
		} catch (err) {
			throw normalizeFetchError(err, "Tavily");
		} finally {
			clearTimeout(timer);
		}
	}
}

module.exports = {
	TavilySearchAdapter,
};
