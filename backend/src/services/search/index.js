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

function isMockSearchAllowed(env = process.env) {
	if (env.ALLOW_MOCK_SEARCH === "true") return true;
	if (env.ALLOW_MOCK_SEARCH === "false") return false;
	return env.NODE_ENV !== "production";
}

function resolveSearchProviderChain(env = process.env) {
	const providers = createSearchProviders(env);
	const requested = String(env.WEB_SEARCH_PROVIDER || "auto").trim().toLowerCase();
	const allowMock = isMockSearchAllowed(env);

	if (requested && requested !== "auto" && providers[requested]) {
		if (requested === "mock" && !allowMock) {
			return { requested, primary: null, chain: [] };
		}
		const primary = providers[requested];
		const fallbacks = Object.values(providers).filter(
			(p) =>
				p.name !== primary.name &&
				p.isConfigured() &&
				(p.name !== "mock" || allowMock),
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
	const chain =
		configuredLive.length > 0
			? allowMock
				? [...configuredLive, providers.mock]
				: configuredLive
			: allowMock
				? [providers.mock]
				: [];

	return {
		requested: requested || "auto",
		primary: chain[0] || null,
		chain,
	};
}

function getSearchStatus(env = process.env) {
	const providers = createSearchProviders(env);
	const { requested, primary } = resolveSearchProviderChain(env);
	return {
		requestedProvider: requested,
		activeProvider: primary?.name || "none",
		isLiveSearch: Boolean(primary && primary.name !== "mock" && primary.isConfigured()),
		allowMockSearch: isMockSearchAllowed(env),
		providers: {
			tavily: providers.tavily.isConfigured(),
			brave: providers.brave.isConfigured(),
			google: providers.google.isConfigured(),
			mock: isMockSearchAllowed(env),
		},
	};
}

module.exports = {
	createSearchProviders,
	isMockSearchAllowed,
	resolveSearchProviderChain,
	getSearchStatus,
};
