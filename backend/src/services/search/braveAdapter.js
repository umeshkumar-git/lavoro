const {
	SearchProvider,
	normalizeSearchResult,
	normalizeFetchError,
} = require("./searchProvider");

class BraveSearchAdapter extends SearchProvider {
	constructor({ apiKey, fetchImpl, timeoutMs = 8000 } = {}) {
		super("brave");
		this.apiKey = apiKey || process.env.BRAVE_SEARCH_API_KEY || "";
		this.fetchImpl = fetchImpl || globalThis.fetch;
		this.timeoutMs = timeoutMs;
	}

	isConfigured() {
		return Boolean(this.apiKey && !this.apiKey.startsWith("your_"));
	}

	async search(query, options = {}) {
		if (!this.isConfigured()) {
			const err = new Error("Brave Search API key is not configured.");
			err.statusCode = 401;
			throw err;
		}

		const limit = Math.min(Number(options.limit || 5), 10);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(new Error("Brave search timeout")), this.timeoutMs);

		try {
			const url = new URL("https://api.search.brave.com/res/v1/web/search");
			url.searchParams.set("q", String(query || "").slice(0, 400));
			url.searchParams.set("count", String(limit));

			const response = await this.fetchImpl(url.toString(), {
				method: "GET",
				headers: {
					Accept: "application/json",
					"X-Subscription-Token": this.apiKey,
				},
				signal: controller.signal,
			});

			if (!response.ok) {
				const err = new Error(`Brave Search returned HTTP ${response.status}`);
				err.statusCode = response.status === 401 || response.status === 403 ? 401 : response.status;
				throw err;
			}

			let data;
			try {
				data = await response.json();
			} catch (jsonErr) {
				if (controller.signal.aborted) {
					throw normalizeFetchError(jsonErr, "Brave");
				}
				const err = new Error("Brave Search returned invalid JSON response.");
				err.statusCode = 502;
				throw err;
			}
			if (!data || typeof data !== "object" || !Array.isArray(data?.web?.results)) {
				const err = new Error("Brave Search returned an unexpected payload structure.");
				err.statusCode = 502;
				throw err;
			}
			const results = data.web.results
				.map((item, idx) =>
					normalizeSearchResult(
						{
							title: item.title,
							url: item.url,
							snippet: item.description,
							publishedAt: item.age || item.page_age || null,
							score: Math.max(0.4, 0.9 - idx * 0.08),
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
			throw normalizeFetchError(err, "Brave");
		} finally {
			clearTimeout(timer);
		}
	}
}

module.exports = {
	BraveSearchAdapter,
};
