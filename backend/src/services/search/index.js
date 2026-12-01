const { TavilySearchAdapter } = require("./tavilyAdapter");
const { BraveSearchAdapter } = require("./braveAdapter");
const { GoogleSearchAdapter } = require("./googleAdapter");
const { MockSearchAdapter } = require("./mockSearchAdapter");

function createSearchProviders(env = process.env) {
	return {
		tavily: new TavilySearchAdapter({ apiKey: env.TAVILY_API_KEY }),
		brave: new BraveSearchAdapter({ apiKey: env.BRAVE_SEARCH_API_KEY }),
		google: new GoogleSearchAdapter({
			apiKey: env.GOOGLE_SEARCH_API_KEY,
			engineId: env.GOOGLE_SEARCH_ENGINE_ID,
		}),
		mock: new MockSearchAdapter(),
	};
}

function resolveSearchProviderChain(env = process.env) {
	const providers = createSearchProviders(env);
	const requested = String(env.WEB_SEARCH_PROVIDER || "auto").trim().toLowerCase();

	if (requested && requested !== "auto" && providers[requested]) {
		const primary = providers[requested];
		const fallbacks = Object.values(providers).filter(
			(p) => p.name !== primary.name && p.isConfigured(),
		);
		return {
			requested,
			primary,
			chain: primary.isConfigured() ? [primary, ...fallbacks] : [primary],
		};
	}

	const configuredLive = [providers.tavily, providers.brave, providers.google].filter((p) =>
		p.isConfigured(),
	);
	const chain = configuredLive.length > 0 ? [...configuredLive, providers.mock] : [providers.mock];

	return {
		requested: requested || "auto",
		primary: chain[0],
		chain,
	};
}

function getSearchStatus(env = process.env) {
	const providers = createSearchProviders(env);
	const { requested, primary } = resolveSearchProviderChain(env);
	return {
		requestedProvider: requested,
		activeProvider: primary.name,
		isLiveSearch: primary.name !== "mock" && primary.isConfigured(),
		providers: {
			tavily: providers.tavily.isConfigured(),
			brave: providers.brave.isConfigured(),
			google: providers.google.isConfigured(),
			mock: true,
		},
	};
}

module.exports = {
	createSearchProviders,
	resolveSearchProviderChain,
	getSearchStatus,
};
