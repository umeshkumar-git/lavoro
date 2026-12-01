const logger = require("../config/logger");
const { resolveSearchProviderChain, getSearchStatus } = require("./search");
const { extractDomain, isSafeHttpUrl } = require("./search/searchProvider");
const { safeFetchUrl } = require("./search/safeFetcher");

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

const AUTHORITATIVE_DOMAIN_BOOSTS = [
	"census.gov",
	"bls.gov",
	"cdc.gov",
	"data.gov",
	"sec.gov",
	"nasa.gov",
	"nih.gov",
	"who.int",
	"worldbank.org",
	"un.org",
	"react.dev",
	"developer.mozilla.org",
	"arxiv.org",
	"ai.google.dev",
	"github.com",
	"wikipedia.org",
];

const PRODUCTIVITY_EXCLUSIONS = [
	/\b(create|add|delete|list|show)\s+(a\s+)?(task|reminder|to-do|todo)\b/i,
	/\b(plan my day|daily briefing|morning briefing|email triage|summarize my pending tasks)\b/i,
	/\b(search (the )?(codebase|project|repo)|query documents|search knowledge base)\b/i,
];

const SEARCH_INTENT_PATTERNS = [
	/^\/search\b/i,
	/\b(latest|breaking|news|recent developments|current pricing|current trends)\b/i,
	/\b(current|currently|present|today'?s)\s+(?!task|tasks|reminder|reminders|plan|schedule|file|code|mode|tab)[a-z]/i,
	/\b(population|census|gdp|inflation|interest rate|exchange rate|stock price|weather|headcount)\b/i,
	/\b(what happened|today'?s news|news today|events today|this week'?s news)\b/i,
	/\b(2025|2026|2027)\b/,
	/\b(developments in|state of|trends in)\b/i,
	/\b(compare|pricing|cost|price|release date|version|benchmark)\b/i,
	/\b(internship opportunities|openings|find the best|best .* resources)\b/i,
	/\b(search the web|look up online|web search)\b/i,
];

function shouldUseWebSearch(message = "", options = {}) {
	if (options.webSearch === true || options.mode === "research") {
		return { needsSearch: true, reason: "explicit-web-search" };
	}
	if (options.webSearch === false) {
		return { needsSearch: false, reason: "explicitly-disabled" };
	}

	const text = String(message || "").trim();
	if (!text) return { needsSearch: false, reason: "empty" };

	if (PRODUCTIVITY_EXCLUSIONS.some((rx) => rx.test(text))) {
		return { needsSearch: false, reason: "local-productivity-tool" };
	}

	const matched = SEARCH_INTENT_PATTERNS.find((rx) => rx.test(text));
	if (matched) {
		return { needsSearch: true, reason: "realtime-or-external-intent" };
	}

	return { needsSearch: false, reason: "direct-ai-reasoning" };
}

function generateSearchQueries(message = "") {
	const cleaned = String(message || "")
		.replace(/^\/search\s+/i, "")
		.replace(/^(please|can you|could you|tell me|explain|find|search for)\s+/i, "")
		.replace(/[?!]+$/g, "")
		.trim();

	if (!cleaned) return [];

	const queries = [];
	if (/\s+OR\s+/.test(cleaned)) {
		const clauses = cleaned
			.split(/\s+OR\s+/)
			.map((part) => part.replace(/^["']+|["']+$/g, "").trim())
			.filter(Boolean);
		queries.push(...clauses.map((c) => c.slice(0, 200)));
	}
	queries.push(cleaned.slice(0, 200));

	const compareMatch = cleaned.match(/\bcompare\s+(.+?)\s+(?:and|vs\.?|versus)\s+(.+)/i);
	if (compareMatch) {
		const left = compareMatch[1].trim();
		const right = compareMatch[2].trim();
		if (left && right) {
			queries.push(`${left} specs benchmarks`.slice(0, 200));
			queries.push(`${right} specs benchmarks`.slice(0, 200));
		}
	}

	return Array.from(new Set(queries)).slice(0, 3);
}

function canonicalizeUrl(rawUrl) {
	try {
		const url = new URL(rawUrl);
		url.hostname = url.hostname.replace(/^www\./i, "");
		url.hash = "";
		for (const key of Array.from(url.searchParams.keys())) {
			if (key.toLowerCase().startsWith("utm_") || key === "ref" || key === "fbclid") {
				url.searchParams.delete(key);
			}
		}
		if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
			url.pathname = url.pathname.slice(0, -1);
		}
		return url.toString();
	} catch {
		return rawUrl;
	}
}

function dedupeAndRankResults(results = [], options = {}) {
	const blockedDomains = new Set(
		(options.blockedDomains || []).map((d) => String(d).toLowerCase().replace(/^www\./, "")),
	);
	const maxResults = Math.min(Number(options.maxResults || 5), 10);

	const seen = new Map();
	for (const item of results) {
		if (!item?.url || !isSafeHttpUrl(item.url)) continue;
		const domain = (item.domain || extractDomain(item.url)).toLowerCase();
		if (!domain || blockedDomains.has(domain)) continue;

		const canonical = canonicalizeUrl(item.url);
		let score = typeof item.score === "number" ? item.score : 0.5;

		if (AUTHORITATIVE_DOMAIN_BOOSTS.some((d) => domain === d || domain.endsWith(`.${d}`))) {
			score += 0.12;
		}
		if (domain.endsWith(".gov") || domain.endsWith(".edu")) {
			score += 0.1;
		}
		if (item.publishedAt) {
			score += 0.05;
		}

		const candidate = {
			...item,
			domain,
			url: item.url,
			canonicalUrl: canonical,
			score: Number(score.toFixed(4)),
		};

		const existing = seen.get(canonical);
		if (!existing || candidate.score > existing.score) {
			seen.set(canonical, candidate);
		}
	}

	return Array.from(seen.values())
		.sort((a, b) => b.score - a.score)
		.slice(0, maxResults);
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

class SearchService {
	constructor(options = {}) {
		this.cache = new Map();
		this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
		this.resolveChain = options.resolveChain || (() => resolveSearchProviderChain(process.env));
		this.fetchPage = options.fetchPage || safeFetchUrl;
	}

	clearCache() {
		this.cache.clear();
	}

	async _searchProviderWithRetry(provider, query, options = {}) {
		if (typeof provider.isConfigured === "function" && !provider.isConfigured()) {
			const unconfiguredErr = new Error(`${provider.name} provider is not configured.`);
			unconfiguredErr.statusCode = 401;
			throw unconfiguredErr;
		}
		const maxRetries = Math.min(Math.max(Number(options.maxRetries ?? 1), 0), 2);
		let attempt = 0;
		let lastError = null;

		while (attempt <= maxRetries) {
			try {
				return await provider.search(query, options);
			} catch (err) {
				lastError = err;
				if (
					[400, 401, 403, 404, 422].includes(err.statusCode) ||
					attempt >= maxRetries
				) {
					break;
				}
				await sleep(150 * (attempt + 1));
				attempt += 1;
			}
		}

		throw lastError;
	}

	async executeWebSearch(message, options = {}) {
		const startedAt = Date.now();
		const queries =
			Array.isArray(options.queries) && options.queries.length > 0
				? options.queries
				: generateSearchQueries(message);
		const maxResults = Math.min(Number(options.maxResults || 5), 10);

		options.onProgress?.({
			stage: "searching",
			message: "Searching the web...",
			queries,
			sourcesCount: 0,
		});

		if (queries.length === 0) {
			const limitation = "Please enter a non-empty search query.";
			options.onProgress?.({
				stage: "error",
				isError: true,
				message: limitation,
				queries: [],
				sources: [],
				sourcesCount: 0,
			});
			return {
				success: false,
				statusCode: 400,
				provider: "none",
				isDemo: false,
				queries: [],
				citations: [],
				sourcesCount: 0,
				limitation,
				errors: [{ provider: "none", statusCode: 400 }],
				cached: false,
				latencyMs: Date.now() - startedAt,
			};
		}

		const { chain, primary } = this.resolveChain();
		if (!Array.isArray(chain) || chain.length === 0) {
			logger.warn(
				{ reason: "WEB_SEARCH_UNCONFIGURED", queriesCount: queries.length },
				"Live web search requested but no active search providers are configured",
			);
			const limitation = "Live web search is currently unavailable.";
			options.onProgress?.({
				stage: "error",
				isError: true,
				message: limitation,
				queries,
				sources: [],
				sourcesCount: 0,
			});
			return {
				success: false,
				statusCode: 503,
				provider: "none",
				isDemo: false,
				queries,
				citations: [],
				sourcesCount: 0,
				limitation,
				errors: [{ provider: "none", statusCode: 503 }],
				cached: false,
				latencyMs: Date.now() - startedAt,
			};
		}

		const cacheKey = `${primary?.name || "none"}::${queries.join("|")}::${maxResults}`;
		const cached = this.cache.get(cacheKey);
		if (cached && Date.now() - cached.cachedAt < this.cacheTtlMs && !options.skipCache) {
			options.onProgress?.({
				stage: "sources",
				message: `Loaded ${cached.data.citations.length} cached sources`,
				queries,
				sources: cached.data.citations,
				sourcesCount: cached.data.citations.length,
			});
			return {
				...cached.data,
				cached: true,
				latencyMs: Date.now() - startedAt,
			};
		}

		const allRawResults = [];
		const errors = [];
		const permanentlyFailedProviders = new Set();
		let activeProviderName = primary?.name || "none";
		let isDemo = activeProviderName === "mock";

		for (const q of queries) {
			let querySucceeded = false;
			for (const provider of chain) {
				if (permanentlyFailedProviders.has(provider.name)) {
					continue;
				}
				try {
					const resp = await this._searchProviderWithRetry(provider, q, {
						limit: maxResults,
						maxRetries: options.maxRetries ?? 1,
					});
					activeProviderName = resp.provider || provider.name;
					isDemo = Boolean(resp.isDemo || activeProviderName === "mock");
					allRawResults.push(...(resp.results || []));
					querySucceeded = true;
					break;
				} catch (err) {
					const statusCode = err.statusCode || 500;
					if ([400, 401, 403, 404, 422].includes(statusCode)) {
						permanentlyFailedProviders.add(provider.name);
					}
					const safeMsg = String(err?.message || "Unknown error").replace(
						/([?&](?:key|api_key|token|cx)=)[^&\s]+/gi,
						"$1[REDACTED]",
					);
					errors.push({
						provider: provider.name,
						statusCode,
						message: safeMsg,
					});
					logger.warn(
						{ provider: provider.name, statusCode, err: safeMsg },
						"Web search provider attempt failed",
					);
				}
			}
			if (!querySucceeded && errors.length > 0) {
				// All providers in chain failed for this query; tracked in errors
			}
		}

		const ranked = dedupeAndRankResults(allRawResults, {
			maxResults,
			blockedDomains: options.blockedDomains,
		});

		options.onProgress?.({
			stage: "analyzing",
			message: ranked.length
				? `Analyzing ${ranked.length} discovered sources...`
				: "No verified web sources returned.",
			queries,
			sources: ranked,
			sourcesCount: ranked.length,
		});

		const shouldFetchContent = Boolean(options.fetchContent) && !isDemo;
		const retrievedAt = new Date().toISOString();

		const citations = [];
		for (let i = 0; i < ranked.length; i++) {
			const item = ranked[i];
			let extractedText = item.snippet;
			let publishedAt = item.publishedAt || null;

			if (shouldFetchContent) {
				try {
					const fetched = await this.fetchPage(item.url, { timeoutMs: 4000 });
					if (fetched?.extractedText) {
						extractedText = fetched.extractedText;
					}
					if (!publishedAt && fetched?.publishedAt) {
						publishedAt = fetched.publishedAt;
					}
				} catch (fetchErr) {
					logger.debug?.(
						{ url: item.url, err: fetchErr.message },
						"Skipping full page fetch; keeping snippet",
					);
				}
			}

			citations.push({
				index: i + 1,
				title: item.title,
				siteName: item.siteName || item.domain,
				domain: item.domain,
				url: item.url,
				publishedAt,
				retrievedAt,
				snippet: item.snippet,
				extractedText,
				provider: item.provider || activeProviderName,
			});
		}

		let limitation = null;
		let statusCode = 200;
		if (citations.length === 0) {
			const hasAuthErr = errors.some((e) => e.statusCode === 401 || e.statusCode === 403);
			const hasRateLimit = errors.some((e) => e.statusCode === 429);
			const hasBadGateway = errors.some((e) => e.statusCode === 502);
			if (hasAuthErr) {
				statusCode = 401;
				limitation = "Live web search is temporarily unavailable due to a service authorization issue.";
			} else if (hasRateLimit) {
				statusCode = 429;
				limitation = "Live web search is temporarily busy due to rate limits. Please try again shortly.";
			} else if (hasBadGateway) {
				statusCode = 502;
				limitation = "Live web search received an invalid upstream response. Please try again shortly.";
			} else if (errors.length > 0) {
				statusCode = 503;
				limitation = "Live web search is temporarily unavailable or timed out. Please try again shortly.";
			} else {
				limitation = "No matching web sources were found for this query.";
			}
		}

		const isSuccess = citations.length > 0 || errors.length === 0;
		const payload = {
			success: isSuccess,
			statusCode: isSuccess ? 200 : statusCode,
			provider: activeProviderName,
			isDemo,
			queries,
			citations,
			sourcesCount: citations.length,
			limitation,
			errors: errors.map((e) => ({ provider: e.provider, statusCode: e.statusCode })),
			cached: false,
			latencyMs: Date.now() - startedAt,
		};

		if (citations.length > 0) {
			this.cache.set(cacheKey, { cachedAt: Date.now(), data: payload });
		}

		options.onProgress?.({
			stage: !isSuccess ? "error" : "sources",
			isError: !isSuccess,
			message:
				citations.length > 0
					? `Consulted ${citations.length} source${citations.length === 1 ? "" : "s"}`
					: limitation || "No matching web sources found.",
			queries,
			sources: citations,
			sourcesCount: citations.length,
		});

		return payload;
	}

	getStatus() {
		return getSearchStatus(process.env);
	}
}

module.exports = {
	SearchService,
	searchService: new SearchService(),
	shouldUseWebSearch,
	generateSearchQueries,
	dedupeAndRankResults,
	canonicalizeUrl,
};
