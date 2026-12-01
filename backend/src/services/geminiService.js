const logger = require("../config/logger");

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;
const USER_FACING_ERROR_MESSAGE =
	"The assistant is busy, please try again in a moment.";
const FALLBACK_EMPTY_MESSAGE =
	"I could not generate a response. Please try again.";

function getErrorStatusCode(error) {
	return (
		error?.status ||
		error?.statusCode ||
		error?.response?.status ||
		error?.cause?.status ||
		error?.cause?.statusCode ||
		error?.error?.code ||
		error?.statusText
	);
}

function collectErrorText(error) {
	const msg = String(error?.message || "");
	const causeMsg = String(error?.cause?.message || "");
	const nestedMsg = String(error?.error?.message || "");
	const nestedStatus = String(error?.error?.status || "");
	const details = Array.isArray(error?.errorDetails)
		? JSON.stringify(error.errorDetails)
		: "";
	const nestedDetails = Array.isArray(error?.error?.details)
		? JSON.stringify(error.error.details)
		: "";
	return `${msg} ${causeMsg} ${nestedMsg} ${nestedStatus} ${details} ${nestedDetails}`;
}

function isQuotaExhaustedError(error) {
	if (!error) return false;
	const status = getErrorStatusCode(error);
	const combined = collectErrorText(error);

	return (
		(status === 429 || status === "RESOURCE_EXHAUSTED" || /\b429\b/.test(combined)) &&
		/exceeded your current quota|quota exceeded|check your plan and billing|QuotaFailure|GenerateRequestsPerDay|limit:\s*0/i.test(
			combined,
		)
	);
}

function isDefinitiveNonRetryableGeminiError(error) {
	if (!error) return false;
	const status = getErrorStatusCode(error);
	if (status === 400 || status === 401 || status === 403) {
		return true;
	}
	const combined = collectErrorText(error);
	if (/API_KEY_INVALID|invalid api key|permission_denied/i.test(combined)) {
		return true;
	}
	return isQuotaExhaustedError(error);
}

function isTransientError(error) {
	if (!error) return false;
	if (isDefinitiveNonRetryableGeminiError(error)) {
		return false;
	}

	const status = getErrorStatusCode(error);

	// Retry 429 (non-quota transient rate limit), 500, 503
	if (status === 429 || status === 500 || status === 503) {
		return true;
	}

	// Retry timeouts and network disconnects
	const msg = String(error.message || "").toLowerCase();
	const code = String(error.code || "").toUpperCase();
	if (
		error.name === "AbortError" ||
		msg.includes("timeout") ||
		msg.includes("timed out") ||
		msg.includes("econnreset") ||
		msg.includes("enotfound") ||
		msg.includes("econnrefused") ||
		msg.includes("fetch failed") ||
		msg.includes("network error") ||
		[
			"ECONNRESET",
			"ETIMEDOUT",
			"ENOTFOUND",
			"ECONNREFUSED",
			"EAI_AGAIN",
		].includes(code)
	) {
		return true;
	}

	return false;
}

function calculateBackoffDelay(attempt, baseDelay = 1000) {
	const exponential = baseDelay * Math.pow(2, attempt);
	const jitter = Math.floor(Math.random() * 200);
	return exponential + jitter;
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes a Gemini API call with:
 * - 15-second timeout via AbortController
 * - Up to 2 retries for transient failures (429, 500, 503, network) with exponential backoff & jitter
 * - Immediate abort on non-transient errors (400, 401)
 * - Safe server-side logging without leaking keys or stack traces
 * - Graceful user-facing messages on failure or empty/malformed responses
 *
 * @param {Function} callFn - Function receiving ({ signal }) and returning a Promise (e.g. model.generateContent or chat.sendMessage)
 * @param {Object} [options]
 * @param {number} [options.timeoutMs=15000]
 * @param {number} [options.maxRetries=2]
 * @param {number} [options.baseDelay=1000]
 * @returns {Promise<{ success: boolean, text: string, raw?: any, isFallback?: boolean, error?: string, attempts: number }>}
 */
async function callGemini(callFn, options = {}) {
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const maxRetries = options.maxRetries ?? MAX_RETRIES;
	const baseDelay = options.baseDelay ?? 1000;

	let lastError = null;
	let attempts = 0;

	while (attempts <= maxRetries) {
		const controller = new AbortController();
		const timeoutId = setTimeout(() => {
			controller.abort(
				new Error(`Gemini call timed out after ${timeoutMs}ms`),
			);
		}, timeoutMs);

		try {
			const result = await callFn({ signal: controller.signal });
			clearTimeout(timeoutId);

			// Extract text safely from response
			let text = "";
			if (typeof result?.response?.text === "function") {
				text = result.response.text();
			} else if (typeof result?.text === "function") {
				text = result.text();
			} else if (typeof result?.text === "string") {
				text = result.text;
			} else if (
				typeof result?.response?.candidates?.[0]?.content?.parts?.[0]
					?.text === "string"
			) {
				text = result.response.candidates[0].content.parts[0].text;
			}

			// Validate response is not empty or whitespace-only
			if (!text || !String(text).trim()) {
				logger.warn(
					{ attempt: attempts + 1, hasResult: Boolean(result) },
					"Gemini returned empty or malformed response; using fallback message",
				);
				return {
					success: true,
					text: FALLBACK_EMPTY_MESSAGE,
					isFallback: true,
					attempts: attempts + 1,
					raw: result,
				};
			}

			return {
				success: true,
				text: String(text).trim(),
				isFallback: false,
				attempts: attempts + 1,
				raw: result,
			};
		} catch (error) {
			clearTimeout(timeoutId);
			lastError = error;
			attempts++;

			// Server-side logging only - never leak API keys or raw stacks to client
			const isAbort =
				error.name === "AbortError" || error.message?.includes("timed out");
			const status = error.status || error.statusCode || error.response?.status;
			logger.warn(
				{
					attempt: attempts,
					errorName: error.name,
					errorMessage: error.message,
					status,
					isAbort,
				},
				"Gemini API invocation attempt failed",
			);

			// If error is not transient, break immediately without retrying
			if (!isTransientError(error)) {
				logger.info(
					{ status, attempt: attempts },
					"Non-transient error encountered (e.g. 400/401); skipping retries",
				);
				break;
			}

			// If we have retries left, wait with exponential backoff & jitter
			if (attempts <= maxRetries) {
				const delay = calculateBackoffDelay(attempts - 1, baseDelay);
				await sleep(delay);
			}
		}
	}

	// Final failure: log details server-side, return sanitized user-facing message
	logger.error(
		{
			totalAttempts: attempts,
			finalError: lastError?.message,
			status: lastError?.status || lastError?.statusCode,
		},
		"Gemini API permanently failed after retries",
	);

	return {
		success: false,
		text: USER_FACING_ERROR_MESSAGE,
		error: USER_FACING_ERROR_MESSAGE,
		status: getErrorStatusCode(lastError),
		rawError: lastError,
		isFallback: true,
		attempts,
	};
}

module.exports = {
	callGemini,
	isTransientError,
	isQuotaExhaustedError,
	isDefinitiveNonRetryableGeminiError,
	calculateBackoffDelay,
	USER_FACING_ERROR_MESSAGE,
	FALLBACK_EMPTY_MESSAGE,
	DEFAULT_TIMEOUT_MS,
	MAX_RETRIES,
};
