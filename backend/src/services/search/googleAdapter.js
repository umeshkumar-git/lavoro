const {
	SearchProvider,
	normalizeSearchResult,
	normalizeFetchError,
} = require("./searchProvider");

class GoogleSearchAdapter extends SearchProvider {
	constructor({ apiKey, engineId, fetchImpl, timeoutMs = 8000 } = {}) {
		super("google");
		this.apiKey = apiKey || process.env.GOOGLE_SEARCH_API_KEY || "";
		this.engineId = engineId || process.env.GOOGLE_SEARCH_ENGINE_ID || "";
		this.fetchImpl = fetchImpl || globalThis.fetch;
		this.timeoutMs = timeoutMs;
	}

	isConfigured() {
		return Boolean(
			this.apiKey &&
				this.engineId &&
				!this.apiKey.startsWith("your_") &&
				!this.engineId.startsWith("your_"),
		);
	}

	async search(query, options = {}) {
		if (!this.isConfigured()) {
			const err = new Error(
				"Google Programmable Search API key or engine ID is not configured.",
			);
			err.statusCode = 401;
			throw err;
		}

		const limit = Math.min(Number(options.limit || 5), 10);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(new Error("Google search timeout")), this.timeoutMs);

		try {
			const url = new URL("https://www.googleapis.com/customsearch/v1");
			url.searchParams.set("key", this.apiKey);
			url.searchParams.set("cx", this.engineId);
			url.searchParams.set("q", String(query || "").slice(0, 400));
			url.searchParams.set("num", String(limit));

			const response = await this.fetchImpl(url.toString(), {
				method: "GET",
				headers: { Accept: "application/json" },
				signal: controller.signal,
			});

			if (!response.ok) {
				const err = new Error(`Google Search returned HTTP ${response.status}`);
				err.statusCode = response.status === 401 || response.status === 403 ? 401 : response.status;
				throw err;
			}

			let data;
			try {
				data = await response.json();
			} catch (jsonErr) {
				if (controller.signal.aborted) {
					throw normalizeFetchError(jsonErr, "Google");
				}
				const err = new Error("Google Search returned invalid JSON response.");
				err.statusCode = 502;
				throw err;
			}
			const hasValidShape =
				data &&
				typeof data === "object" &&
				(Array.isArray(data.items) ||
					(data.searchInformation && typeof data.searchInformation === "object"));
			if (!hasValidShape) {
				const err = new Error("Google Search returned an unexpected payload structure.");
				err.statusCode = 502;
				throw err;
			}
			const results = (data.items || [])
				.map((item, idx) =>
					normalizeSearchResult(
						{
							title: item.title,
							url: item.link,
							snippet: item.snippet,
							publishedAt:
								item.pagemap?.metatags?.[0]?.["article:published_time"] || null,
							score: Math.max(0.4, 0.92 - idx * 0.08),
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
			throw normalizeFetchError(err, "Google");
		} finally {
			clearTimeout(timer);
		}
	}
}

module.exports = {
	GoogleSearchAdapter,
};
