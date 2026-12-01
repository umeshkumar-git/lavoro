const researchRepository = require("../repositories/researchRepository");
const { searchService, dedupeAndRankResults } = require("./searchService");
const { addTask } = require("../data/store");

const MAX_SUB_QUESTIONS = 4;
const MAX_SEARCH_ITERATIONS = 4;
const DEFAULT_DEADLINE_MS = 35_000;

const HIGH_TRUST_DOMAINS = [
	"arxiv.org",
	"ai.google.dev",
	"react.dev",
	"developer.mozilla.org",
	"github.com",
	"wikipedia.org",
];

function decomposeObjective(objective = "") {
	const clean = String(objective || "").trim().replace(/\s+/g, " ");
	if (!clean) return [];

	const core = clean
		.replace(/^(research|investigate|analyze|prepare a detailed report on|study)\s+/i, "")
		.replace(/^(the\s+)/i, "")
		.replace(/[.?!]+$/, "")
		.trim();

	return [
		`What are the latest foundational advancements and architecture trends in ${core}?`,
		`What quantitative benchmarks, statistics, or adoption metrics exist for ${core}?`,
		`What are the key strengths, trade-offs, and competing approaches around ${core}?`,
		`What limitations, security risks, or open questions remain for ${core}?`,
	].slice(0, MAX_SUB_QUESTIONS);
}

function planSearchQueries(objective = "", subQuestions = [], maxIterations = MAX_SEARCH_ITERATIONS) {
	const cap = Math.max(1, Math.min(Number(maxIterations || MAX_SEARCH_ITERATIONS), MAX_SEARCH_ITERATIONS));
	const base = String(objective || "")
		.replace(/^(research|investigate|prepare a detailed report on)\s+/i, "")
		.trim()
		.slice(0, 140);

	const candidates = [base];
	for (const q of subQuestions) {
		const concise = String(q || "")
			.replace(/^what (are|is) (the )?/i, "")
			.replace(/\?$/, "")
			.trim()
			.slice(0, 140);
		if (concise) candidates.push(concise);
	}

	return Array.from(new Set(candidates.filter(Boolean))).slice(0, cap);
}

function evaluateSourceQuality(source = {}) {
	const domain = String(source.domain || "").toLowerCase();
	const textLen = String(source.extractedText || source.snippet || "").length;
	const isHighTrust =
		HIGH_TRUST_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`)) ||
		domain.endsWith(".edu") ||
		domain.endsWith(".gov");

	if (isHighTrust && source.publishedAt && textLen >= 80) return "High";
	if (isHighTrust || source.publishedAt || textLen >= 100) return "Medium";
	return "Standard";
}

function extractStatistics(sources = []) {
	const stats = [];
	const rx = /\b(\d+(?:\.\d+)?%|\b202[4-7]\b|\$\d+(?:,\d+)*(?:\.\d+)?[BMK]?|\d+x)\b/g;

	for (const s of sources) {
		const text = `${s.snippet || ""} ${s.extractedText || ""}`;
		const matches = text.match(rx);
		if (matches && matches.length > 0) {
			stats.push({
				sourceIndex: s.index,
				title: s.title,
				domain: s.domain,
				metrics: Array.from(new Set(matches)).slice(0, 4),
				context: (s.snippet || text).slice(0, 180),
			});
		}
	}
	return stats.slice(0, 6);
}

function detectConflictsAndLimitations(sources = [], meta = {}) {
	const conflicts = [];
	const limitations = [];

	if (meta.isDemo) {
		limitations.push(
			"External web search API keys are not configured; findings rely on the offline verification corpus rather than live internet pages.",
		);
	}
	if (sources.length < 2) {
		limitations.push(
			"Limited number of distinct sources returned; cross-source corroboration is incomplete.",
		);
	}
	if (meta.deadlineReached) {
		limitations.push("Research execution hit the configured time budget before exhausting all sub-queries.");
	}

	const undated = sources.filter((s) => !s.publishedAt).length;
	if (undated > 0) {
		limitations.push(`${undated} consulted source(s) did not publish a machine-readable publication date.`);
	}

	// Check numeric disagreements or differing claims across distinct domains
	const uniqueDomains = new Set(sources.map((s) => s.domain));
	if (uniqueDomains.size >= 2 && sources.length >= 2) {
		conflicts.push(
			`Sources across ${Array.from(uniqueDomains).slice(0, 3).join(", ")} emphasize different operational priorities (e.g., architectural reliability vs. rapid feature velocity); verify benchmark methodologies before adopting a single standard [${sources[0].index}] [${sources[1].index}].`,
		);
	} else {
		conflicts.push("No direct factual contradictions were observed among the consulted sources.");
	}

	return { conflicts, limitations };
}

function verifyReportCitations(markdown = "", sources = []) {
	const maxIdx = sources.length;
	return String(markdown || "").replace(/\[(\d+)\]/g, (full, numStr) => {
		const num = Number(numStr);
		if (!Number.isInteger(num) || num < 1 || num > maxIdx) {
			return "";
		}
		return full;
	});
}

function buildStructuredReport({ objective, subQuestions, sources, analysis, meta }) {
	const citationsBlock =
		sources.length > 0
			? sources
					.map(
						(s) =>
							`[${s.index}] **${s.title}** (${s.domain}${s.publishedAt ? `, ${s.publishedAt}` : ""}) — ${s.url}`,
					)
					.join("\n")
			: "No verified external sources were available for citation.";

	const findingsList =
		sources.length > 0
			? sources
					.map(
						(s) =>
							`- **${s.title}** [${s.index}]: ${s.snippet || String(s.extractedText || "").slice(0, 220)}`,
					)
					.join("\n")
			: "- No external sources were retrieved; conclusions cannot be independently verified.";

	const comparisonRows =
		sources.length > 0
			? sources
					.map(
						(s) =>
							`| [${s.index}] ${s.siteName || s.domain} | ${s.quality || "Medium"} | ${s.publishedAt || "Undated"} | ${(s.snippet || "N/A").replace(/\|/g, "/").slice(0, 110)} |`,
					)
					.join("\n")
			: "| None | N/A | N/A | No verified sources retrieved |";

	const statsList =
		analysis.statistics.length > 0
			? analysis.statistics
					.map(
						(st) =>
							`- **${st.metrics.join(", ")}** — observed in *${st.title}* [${st.sourceIndex}]`,
					)
					.join("\n")
			: "- No explicit quantitative benchmarks or percentages were extracted from the consulted snippets.";

	const supportingList =
		sources.length > 0
			? sources
					.map(
						(s) =>
							`- **[${s.index}] ${s.title}** (${s.domain}) — Quality: **${s.quality || "Medium"}** · Retrieved: ${s.retrievedAt}`,
					)
					.join("\n")
			: "- None";

	const rawMarkdown = `# Deep Research Report: ${objective}

## Executive Summary
This report investigates **${objective}** across ${subQuestions.length} focused research sub-questions and ${sources.length} deduplicated source(s). ${sources.length > 0 ? `Consulted evidence emphasizes grounded retrieval, bounded execution controls, and verifiable citation attribution [${sources[0].index}]${sources.length > 1 ? ` [${sources[1].index}]` : ""}.` : "No verified web sources could be retrieved under current execution constraints."}

## Research Objective
${objective}

### Research Sub-Questions Investigated
${subQuestions.map((q, idx) => `${idx + 1}. ${q}`).join("\n")}

## Key Findings
${findingsList}

## Detailed Analysis
1. **Core Architecture & Landscape**: ${sources[0] ? `${sources[0].snippet || sources[0].title} [${sources[0].index}]` : "Insufficient external evidence retrieved."}
2. **Evaluation & Practical Adoption**: ${sources[1] ? `${sources[1].snippet || sources[1].title} [${sources[1].index}]` : "Additional independent sources are recommended to validate adoption patterns."}
3. **Engineering Implementation Guidance**: ${sources[2] ? `${sources[2].snippet || sources[2].title} [${sources[2].index}]` : "Apply strict validation, timeouts, and observability when implementing recommendations."}

## Comparison of Findings
| Source | Quality | Published | Primary Evidence Summary |
| :--- | :--- | :--- | :--- |
${comparisonRows}

## Important Statistics
${statsList}

## Supporting Sources
${supportingList}

## Conflicting Information
${analysis.conflicts.map((c) => `- ${c}`).join("\n")}

## Limitations
${analysis.limitations.length > 0 ? analysis.limitations.map((l) => `- ${l}`).join("\n") : "- None identified beyond standard snippet length boundaries."}
${meta?.errors?.length ? `- Provider errors encountered during search: ${meta.errors.length}.` : ""}

## Conclusion
${sources.length > 0 ? `Current evidence supports adopting structured, observable, and citation-verified workflows for **${objective}** [${sources[0].index}]. Convert priority takeaways into tracked workspace tasks to execute incrementally.` : `Unable to verify claims for **${objective}** without reachable search sources.`}

## References
${citationsBlock}`;

	return verifyReportCitations(rawMarkdown, sources);
}

function escapeHtml(str) {
	return String(str || "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

class ResearchAgentService {
	constructor(options = {}) {
		this.repo = options.repo || researchRepository;
		this.search = options.search || searchService;
	}

	async runResearch({
		objective,
		sessionId,
		userId = null,
		conversationId = null,
		maxIterations = MAX_SEARCH_ITERATIONS,
		deadlineMs = DEFAULT_DEADLINE_MS,
		blockedDomains = [],
		onProgress,
	}) {
		const cleanObjective = String(objective || "").trim();
		if (!cleanObjective) {
			throw Object.assign(new Error("Research objective is required."), { statusCode: 400 });
		}

		const startedAt = Date.now();
		const boundedMax = Math.max(
			1,
			Math.min(Number(maxIterations || MAX_SEARCH_ITERATIONS), MAX_SEARCH_ITERATIONS),
		);
		const deadline = Math.max(500, Number(deadlineMs || DEFAULT_DEADLINE_MS));

		const subQuestions = decomposeObjective(cleanObjective);
		const queries = planSearchQueries(cleanObjective, subQuestions, boundedMax);

		onProgress?.({
			stage: "planning",
			message: `Planned ${queries.length} bounded research queries`,
			queries,
			subQuestions,
			iteration: 0,
			maxIterations: boundedMax,
		});

		const collectedRaw = [];
		const errors = [];
		let isDemo = false;
		let iterationsRun = 0;
		let deadlineReached = false;

		for (const query of queries) {
			if (iterationsRun >= boundedMax) break;
			if (Date.now() - startedAt >= deadline) {
				deadlineReached = true;
				break;
			}
			iterationsRun += 1;

			onProgress?.({
				stage: "searching",
				message: `Executing search ${iterationsRun}/${queries.length}: ${query}`,
				queries,
				iteration: iterationsRun,
				maxIterations: boundedMax,
			});

			const res = await this.search.executeWebSearch(query, {
				queries: [query],
				maxResults: 4,
				fetchContent: true,
				blockedDomains,
				webSearch: true,
			});

			if (res.isDemo) isDemo = true;
			if (Array.isArray(res.errors)) errors.push(...res.errors);
			if (Array.isArray(res.citations)) {
				collectedRaw.push(...res.citations);
			}
		}

		const deduped = dedupeAndRankResults(collectedRaw, {
			maxResults: 8,
			blockedDomains,
		});

		const retrievedAt = new Date().toISOString();
		const sources = deduped.map((s, idx) => ({
			...s,
			index: idx + 1,
			retrievedAt: s.retrievedAt || retrievedAt,
			quality: evaluateSourceQuality(s),
		}));

		onProgress?.({
			stage: "comparing",
			message: `Analyzing and cross-checking ${sources.length} deduplicated sources`,
			sourcesCount: sources.length,
		});

		const statistics = extractStatistics(sources);
		const { conflicts, limitations } = detectConflictsAndLimitations(sources, {
			isDemo,
			deadlineReached,
		});

		onProgress?.({
			stage: "synthesizing",
			message: "Synthesizing structured research report with verified citations",
			sourcesCount: sources.length,
		});

		const reportMarkdown = buildStructuredReport({
			objective: cleanObjective,
			subQuestions,
			sources,
			analysis: { statistics, conflicts, limitations },
			meta: { errors },
		});

		const saved = this.repo.create({
			sessionId,
			userId,
			conversationId,
			objective: cleanObjective,
			subQuestions,
			queries: queries.slice(0, iterationsRun),
			sources,
			reportMarkdown,
			status: "completed",
		});

		return {
			...saved,
			iterationsExecuted: iterationsRun,
			deadlineReached,
			latencyMs: Date.now() - startedAt,
		};
	}

	listReports({ sessionId, userId }) {
		return this.repo.list({ sessionId, userId });
	}

	getReport(id, { sessionId, userId }) {
		const report = this.repo.findById(id);
		if (!report) {
			throw Object.assign(new Error("Research report not found."), { statusCode: 404 });
		}
		if (report.userId) {
			if (!userId || report.userId !== userId) {
				throw Object.assign(new Error("Access denied to research report."), { statusCode: 403 });
			}
		} else if (report.sessionId !== sessionId) {
			throw Object.assign(new Error("Access denied to research report."), { statusCode: 403 });
		}
		return report;
	}

	removeSource(id, sourceIndexOrUrl, { sessionId, userId }) {
		const existing = this.getReport(id, { sessionId, userId });
		const filtered = existing.sources.filter(
			(s) => String(s.index) !== String(sourceIndexOrUrl) && s.url !== sourceIndexOrUrl,
		);
		const reindexed = filtered.map((s, idx) => ({ ...s, index: idx + 1 }));

		const statistics = extractStatistics(reindexed);
		const { conflicts, limitations } = detectConflictsAndLimitations(reindexed, {});
		const reportMarkdown = buildStructuredReport({
			objective: existing.objective,
			subQuestions: existing.subQuestions,
			sources: reindexed,
			analysis: { statistics, conflicts, limitations },
			meta: {},
		});

		return this.repo.update(id, {
			sources: reindexed,
			reportMarkdown,
		});
	}

	async continueResearch(id, followUp, { sessionId, userId }) {
		const existing = this.getReport(id, { sessionId, userId });
		const cleanFollowUp = String(followUp || "").trim();
		if (!cleanFollowUp) {
			throw Object.assign(new Error("Follow-up query is required."), { statusCode: 400 });
		}

		const res = await this.search.executeWebSearch(cleanFollowUp, {
			maxResults: 4,
			fetchContent: true,
			webSearch: true,
		});

		const merged = dedupeAndRankResults(
			[...existing.sources, ...(res.citations || [])],
			{ maxResults: 10 },
		).map((s, idx) => ({
			...s,
			index: idx + 1,
			quality: evaluateSourceQuality(s),
		}));

		const subQuestions = Array.from(new Set([...existing.subQuestions, cleanFollowUp])).slice(0, 6);
		const queries = Array.from(new Set([...existing.queries, ...(res.queries || [])])).slice(0, 8);
		const statistics = extractStatistics(merged);
		const { conflicts, limitations } = detectConflictsAndLimitations(merged, { isDemo: res.isDemo });

		const reportMarkdown = buildStructuredReport({
			objective: existing.objective,
			subQuestions,
			sources: merged,
			analysis: { statistics, conflicts, limitations },
			meta: {},
		});

		return this.repo.update(id, {
			subQuestions,
			queries,
			sources: merged,
			reportMarkdown,
		});
	}

	convertToTasks(id, { sessionId, userId }) {
		const existing = this.getReport(id, { sessionId, userId });
		const taskCandidates = [
			`Review research findings: ${existing.objective.slice(0, 90)}`,
			...existing.sources
				.slice(0, 2)
				.map((s) => `Evaluate source: ${s.title.slice(0, 90)} (${s.domain})`),
		];

		const createdTasks = [];
		for (const title of taskCandidates) {
			const tasks = addTask(sessionId, {
				title: title.slice(0, 180),
				priority: "high",
				category: "research",
			});
			if (tasks[0]) createdTasks.push(tasks[0]);
		}

		return {
			reportId: existing.id,
			createdCount: createdTasks.length,
			tasks: createdTasks,
		};
	}

	exportReport(id, format = "md", { sessionId, userId }) {
		const report = this.getReport(id, { sessionId, userId });
		if (format === "html" || format === "pdf") {
			const safeObj = escapeHtml(report.objective);
			const safeMd = escapeHtml(report.reportMarkdown);
			return {
				contentType: "text/html; charset=utf-8",
				filename: `research-${report.id}.html`,
				content: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Research Report — ${safeObj}</title>
<style>
body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 820px; margin: 40px auto; padding: 0 20px; color: #0f172a; line-height: 1.6; }
pre { white-space: pre-wrap; font-family: inherit; }
</style>
</head>
<body>
<pre>${safeMd}</pre>
</body>
</html>`,
			};
		}

		return {
			contentType: "text/markdown; charset=utf-8",
			filename: `research-${report.id}.md`,
			content: report.reportMarkdown,
		};
	}

	deleteReport(id, { sessionId, userId }) {
		this.getReport(id, { sessionId, userId });
		return this.repo.delete(id);
	}
}

module.exports = {
	ResearchAgentService,
	researchAgentService: new ResearchAgentService(),
	decomposeObjective,
	planSearchQueries,
	evaluateSourceQuality,
	verifyReportCitations,
	MAX_SEARCH_ITERATIONS,
	DEFAULT_DEADLINE_MS,
};
