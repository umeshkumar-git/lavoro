const Sentry = require("@sentry/node");
const { NodeSDK } = require("@opentelemetry/sdk-node");
const {
	getNodeAutoInstrumentations,
} = require("@opentelemetry/auto-instrumentations-node");
const { OTLPTraceExporter } = require("@opentelemetry/exporter-trace-otlp-http");
const { resourceFromAttributes } = require("@opentelemetry/resources");
const { ATTR_SERVICE_NAME } = require("@opentelemetry/semantic-conventions");

const DUPLICATE_OTEL_SENTRY_INTEGRATIONS = new Set([
	"Http",
	"NodeFetch",
	"Express",
]);

function getLogger() {
	// Load Pino lazily after NodeSDK.start() so @opentelemetry/instrumentation-pino can instrument it.
	return require("./logger");
}

function safeErrorSummary(error) {
	return {
		name: error?.name || "Error",
		code: error?.code,
		message: error?.message || "Unknown error",
	};
}

/**
 * Normalizes an OTLP HTTP trace endpoint URL.
 * Accepts either a collector base URL (e.g. http://localhost:4318) or an explicit
 * signal path (e.g. http://localhost:4318/v1/traces), returning null if invalid.
 * Never logs raw endpoint strings or error.input to avoid leaking URL credentials/tokens.
 */
function resolveOtlpTraceUrl(env = process.env) {
	const explicitTraceUrl = String(env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || "").trim();
	const baseUrl = String(env.OTEL_EXPORTER_OTLP_ENDPOINT || "").trim();
	const envVar = explicitTraceUrl
		? "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"
		: "OTEL_EXPORTER_OTLP_ENDPOINT";
	const raw = explicitTraceUrl || baseUrl;
	if (!raw) return null;

	let parsed;
	try {
		parsed = new URL(raw);
	} catch (error) {
		getLogger().warn(
			{
				envVar,
				errorCode: error?.code || "ERR_INVALID_URL",
				hasScheme: /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw),
			},
			"Invalid OTLP endpoint URL; disabling OpenTelemetry export.",
		);
		return null;
	}

	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		getLogger().warn(
			{
				envVar,
				errorCode: "UNSUPPORTED_PROTOCOL",
				protocol: parsed.protocol,
			},
			"Unsupported OTLP endpoint protocol; disabling OpenTelemetry export.",
		);
		return null;
	}

	if (!explicitTraceUrl) {
		const trimmedPath = parsed.pathname.replace(/\/+$/, "");
		parsed.pathname = trimmedPath.endsWith("/v1/traces")
			? trimmedPath
			: `${trimmedPath}/v1/traces`;
	}

	return parsed.toString();
}

let sdk = null;
const otlpTraceUrl = resolveOtlpTraceUrl(process.env);
if (otlpTraceUrl) {
	try {
		sdk = new NodeSDK({
			resource: resourceFromAttributes({
				[ATTR_SERVICE_NAME]: "lavoro-backend",
			}),
			traceExporter: new OTLPTraceExporter({
				url: otlpTraceUrl,
			}),
			instrumentations: [getNodeAutoInstrumentations()],
		});
		sdk.start();
	} catch (error) {
		getLogger().warn(
			{ error: safeErrorSummary(error) },
			"OpenTelemetry SDK initialization failed; continuing without OTLP tracing.",
		);
		sdk = null;
	}
}

/**
 * Instrumentation ownership:
 * - When OpenTelemetry NodeSDK is active, OTel owns HTTP/Express/fetch/Pino tracing and metrics.
 *   Sentry disables performance span instrumentation and strips duplicate HTTP/NodeFetch/Express hooks,
 *   retaining exception capture and runtime context cleanly.
 * - When only SENTRY_DSN is configured, Sentry owns tracing (tracesSampleRate: 1.0) and error reporting.
 */
let sentryInitialized = false;
if (process.env.SENTRY_DSN) {
	try {
		const otelOwnsTracing = Boolean(sdk);
		const sentryOptions = {
			dsn: process.env.SENTRY_DSN,
			environment: process.env.NODE_ENV || "development",
		};

		if (otelOwnsTracing) {
			sentryOptions.defaultIntegrations = Sentry.getDefaultIntegrationsWithoutPerformance().filter(
				(integration) => !DUPLICATE_OTEL_SENTRY_INTEGRATIONS.has(integration.name),
			);
		} else {
			sentryOptions.tracesSampleRate = 1.0;
		}

		Sentry.init(sentryOptions);
		const client = Sentry.getClient?.();
		sentryInitialized = Boolean(client?.getDsn?.());
		if (!sentryInitialized) {
			getLogger().warn("Sentry DSN could not be parsed; continuing without Sentry reporting.");
		}
	} catch (error) {
		getLogger().warn(
			{ error: safeErrorSummary(error) },
			"Sentry initialization failed; continuing without Sentry reporting.",
		);
		sentryInitialized = false;
	}
}

let shutdownPromise = null;

async function performShutdown() {
	const activeSdk = module.exports.sdk;
	const tasks = [];

	if (activeSdk) {
		tasks.push(
			Promise.resolve()
				.then(() => activeSdk.shutdown())
				.catch((error) => {
					getLogger().warn(
						{ error: safeErrorSummary(error) },
						"OpenTelemetry SDK shutdown failed.",
					);
				}),
		);
	}

	if (sentryInitialized) {
		tasks.push(
			Promise.resolve()
				.then(() => Sentry.close(2000))
				.catch((error) => {
					getLogger().warn(
						{ error: safeErrorSummary(error) },
						"Sentry shutdown failed.",
					);
				}),
		);
	}

	await Promise.allSettled(tasks);
}

function shutdown() {
	if (shutdownPromise) {
		return shutdownPromise;
	}

	shutdownPromise = performShutdown();
	return shutdownPromise;
}

module.exports = {
	sdk,
	otlpTraceUrl,
	isSentryInitialized: () => sentryInitialized,
	resolveOtlpTraceUrl,
	captureException: (error, context = {}) => {
		if (!sentryInitialized) return;
		try {
			const hasContext =
				context && typeof context === "object" && Object.keys(context).length > 0;
			Sentry.captureException(error, hasContext ? { extra: context } : undefined);
		} catch (captureError) {
			getLogger().warn(
				{ error: safeErrorSummary(captureError) },
				"Failed to capture exception in Sentry.",
			);
		}
	},
	shutdown,
};
