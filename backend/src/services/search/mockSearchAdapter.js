const { SearchProvider, normalizeSearchResult } = require("./searchProvider");

const DEMO_CORPUS = [
	{
		keywords: ["ai", "artificial intelligence", "agentic", "llm", "gemini", "model"],
		results: [
			{
				title: "State of Agentic AI Workflows in Production Systems",
				url: "https://ai.google.dev/gemini-api/docs",
				siteName: "Google AI for Developers",
				publishedAt: "2026-11-18",
				score: 0.94,
				snippet:
					"Modern agentic AI architectures combine structured function calling, bounded iteration loops, and source-grounded retrieval to improve reliability.",
			},
			{
				title: "Building Grounded RAG and Citation Pipelines",
				url: "https://arxiv.org/abs/2401.15884",
				siteName: "arXiv",
				publishedAt: "2026-10-29",
				score: 0.89,
				snippet:
					"Retrieval-augmented generation with explicit source attribution reduces unsupported claims and lets users verify cited documents directly.",
			},
			{
				title: "Evaluating Real-Time Search Agents and Tool Use",
				url: "https://github.com/google-gemini/cookbook",
				siteName: "GitHub",
				publishedAt: "2026-11-10",
				score: 0.86,
				snippet:
					"Benchmark evaluations show combining query decomposition with strict SSRF-safe content extraction improves answer accuracy on time-sensitive topics.",
			},
		],
	},
	{
		keywords: ["react", "frontend", "javascript", "node", "web"],
		results: [
			{
				title: "React Official Documentation — Reference & Guides",
				url: "https://react.dev/learn",
				siteName: "React Docs",
				publishedAt: "2026-11-01",
				score: 0.96,
				snippet:
					"Official React documentation covering server components, hooks, state management, and performance optimization patterns.",
			},
			{
				title: "MDN Web Docs — Modern Web APIs & Accessibility",
				url: "https://developer.mozilla.org/en-US/docs/Web",
				siteName: "MDN Web Docs",
				publishedAt: "2026-11-12",
				score: 0.92,
				snippet:
					"Comprehensive web standards documentation covering Fetch, Streams, ARIA semantics, and progressive enhancement.",
			},
		],
	},
	{
		keywords: ["macbook", "pricing", "compare", "internship", "industry", "news", "technology"],
		results: [
			{
				title: "Current Hardware & Tech Industry Analysis Overview",
				url: "https://en.wikipedia.org/wiki/Technology_industry",
				siteName: "Wikipedia",
				publishedAt: "2026-11-22",
				score: 0.85,
				snippet:
					"Industry benchmarks compare Apple Silicon efficiency, cloud inference costs, and software engineering hiring trends for 2026.",
			},
			{
				title: "Software Engineering Internship Preparation Guide",
				url: "https://github.com/SimplifyJobs/Summer2026-Internships",
				siteName: "GitHub",
				publishedAt: "2026-11-25",
				score: 0.9,
				snippet:
					"Curated engineering internship timelines, technical interview preparation resources, and portfolio project evaluation rubrics.",
			},
		],
	},
];

class MockSearchAdapter extends SearchProvider {
	constructor(options = {}) {
		super("mock");
		this.fixtures = options.fixtures || null;
	}

	isConfigured() {
		return true;
	}

	async search(query, options = {}) {
		const normalized = String(query || "").trim().toLowerCase();
		const limit = Math.min(Number(options.limit || 5), 10);

		if (this.fixtures) {
			const items = typeof this.fixtures === "function" ? this.fixtures(query, options) : this.fixtures;
			return {
				provider: this.name,
				isDemo: true,
				results: (items || [])
					.map((r) => normalizeSearchResult(r, this.name))
					.filter(Boolean)
					.slice(0, limit),
			};
		}

		const matched = [];
		for (const group of DEMO_CORPUS) {
			if (group.keywords.some((kw) => normalized.includes(kw))) {
				matched.push(...group.results);
			}
		}

		// Never substitute unrelated corpus entries when no topic keywords match
		const pool = matched;
		return {
			provider: this.name,
			isDemo: true,
			results: pool
				.map((r) => normalizeSearchResult(r, this.name))
				.filter(Boolean)
				.slice(0, limit),
		};
	}
}

module.exports = {
	MockSearchAdapter,
};
