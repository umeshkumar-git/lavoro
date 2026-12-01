const dns = require("node:dns").promises;
const net = require("node:net");

const DEFAULT_FETCH_TIMEOUT_MS = 5000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_REDIRECTS = 3;
const MAX_EXTRACTED_CHARS = 3500;

function isPrivateIPv4(ip) {
	const parts = ip.split(".").map(Number);
	if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
		return true;
	}
	const [a, b] = parts;
	if (a === 0) return true; // 0.0.0.0/8
	if (a === 10) return true; // 10.0.0.0/8
	if (a === 127) return true; // 127.0.0.0/8 loopback
	if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
	if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
	if (a === 192 && b === 168) return true; // 192.168.0.0/16
	if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
	if (a >= 224) return true; // Multicast & reserved
	return false;
}

function isPrivateIPv6(rawIp) {
	const ip = rawIp.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
	if (!ip) return true;
	if (ip === "::" || ip === "::1") return true;

	// IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1 or URL-normalized ::ffff:7f00:1
	const v4MappedDotted = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
	if (v4MappedDotted) {
		return isPrivateIPv4(v4MappedDotted[1]);
	}
	const v4MappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
	if (v4MappedHex) {
		const hi = parseInt(v4MappedHex[1], 16);
		const lo = parseInt(v4MappedHex[2], 16);
		const reconstructed = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
		return isPrivateIPv4(reconstructed);
	}

	// Unique local (fc00::/7 -> fc.. or fd..) and link-local (fe80::/10 -> fe8..feb)
	if (ip.startsWith("fc") || ip.startsWith("fd")) return true;
	if (/^fe[89ab]/.test(ip)) return true;
	if (ip.startsWith("ff")) return true; // multicast

	return false;
}

function isPrivateIp(ip) {
	const cleaned = String(ip || "").replace(/^\[|\]$/g, "");
	const version = net.isIP(cleaned);
	if (version === 4) return isPrivateIPv4(cleaned);
	if (version === 6) return isPrivateIPv6(cleaned);
	return true;
}

function isDisallowedHostname(hostname) {
	const host = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
	if (!host) return true;
	if (
		host === "localhost" ||
		host.endsWith(".localhost") ||
		host.endsWith(".local") ||
		host.endsWith(".internal") ||
		host === "metadata.google.internal"
	) {
		return true;
	}
	if (net.isIP(host)) {
		return isPrivateIp(host);
	}
	return false;
}

async function validatePublicUrl(rawUrl, dnsLookup = (host) => dns.lookup(host, { all: true })) {
	let parsed;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw Object.assign(new Error("Invalid URL format."), { statusCode: 400, code: "SSRF_INVALID_URL" });
	}

	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw Object.assign(new Error(`Blocked disallowed protocol: ${parsed.protocol}`), {
			statusCode: 403,
			code: "SSRF_DISALLOWED_PROTOCOL",
		});
	}

	if (parsed.username || parsed.password) {
		throw Object.assign(new Error("URLs with embedded credentials are blocked."), {
			statusCode: 403,
			code: "SSRF_EMBEDDED_CREDENTIALS",
		});
	}

	const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
	if (isDisallowedHostname(hostname)) {
		throw Object.assign(new Error(`Blocked private or local host: ${hostname}`), {
			statusCode: 403,
			code: "SSRF_PRIVATE_HOST",
		});
	}

	if (!net.isIP(hostname)) {
		let records;
		try {
			records = await dnsLookup(hostname);
		} catch {
			throw Object.assign(new Error(`DNS lookup failed for ${hostname}`), {
				statusCode: 403,
				code: "SSRF_DNS_FAILED",
			});
		}

		const list = Array.isArray(records) ? records : [records];
		if (!list.length) {
			throw Object.assign(new Error(`DNS returned no addresses for ${hostname}`), {
				statusCode: 403,
				code: "SSRF_DNS_EMPTY",
			});
		}

		for (const rec of list) {
			const addr = typeof rec === "string" ? rec : rec?.address;
			if (!addr || isPrivateIp(addr)) {
				throw Object.assign(
					new Error(`Blocked host ${hostname} resolving to private IP ${addr || "unknown"}`),
					{ statusCode: 403, code: "SSRF_DNS_PRIVATE_IP" },
				);
			}
		}
	}

	return parsed;
}

function decodeBasicEntities(str) {
	return str
		.replace(/&nbsp;/gi, " ")
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#39;/gi, "'");
}

function extractReadableContentFromHtml(html = "") {
	const raw = String(html || "");
	const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
	const title = titleMatch ? decodeBasicEntities(titleMatch[1]).replace(/\s+/g, " ").trim() : "";

	const dateMetaMatch =
		raw.match(/<meta[^>]+(?:property|name)=["'](?:article:published_time|datePublished|publish_date|date)["'][^>]+content=["']([^"']+)["']/i) ||
		raw.match(/<time[^>]+datetime=["']([^"']+)["']/i);
	const publishedAt = dateMetaMatch ? dateMetaMatch[1].trim() : null;

	const stripped = raw
		.replace(/<script[\s\S]*?<\/script>/gi, " ")
		.replace(/<style[\s\S]*?<\/style>/gi, " ")
		.replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
		.replace(/<[^>]+>/g, " ");

	const text = decodeBasicEntities(stripped)
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, MAX_EXTRACTED_CHARS);

	return { title, publishedAt, text };
}

async function readBoundedBody(response, maxBytes = MAX_RESPONSE_BYTES) {
	if (!response.body || typeof response.body.getReader !== "function") {
		const txt = await response.text();
		return { text: txt.slice(0, maxBytes), truncated: txt.length > maxBytes };
	}

	const reader = response.body.getReader();
	const decoder = new TextDecoder("utf-8", { fatal: false });
	let received = 0;
	let out = "";
	let truncated = false;

	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value) continue;

		if (received + value.byteLength > maxBytes) {
			const remaining = maxBytes - received;
			if (remaining > 0) {
				out += decoder.decode(value.slice(0, remaining), { stream: false });
			}
			truncated = true;
			await reader.cancel().catch(() => {});
			break;
		}

		received += value.byteLength;
		out += decoder.decode(value, { stream: true });
	}

	if (!truncated) {
		out += decoder.decode();
	}

	return { text: out, truncated };
}

/**
 * Fetches an external web page with SSRF validation, manual redirect checks,
 * size caps, and timeouts.
 */
async function safeFetchUrl(rawUrl, options = {}) {
	const fetchImpl = options.fetchImpl || globalThis.fetch;
	const dnsLookup = options.dnsLookup;
	const timeoutMs = options.timeoutMs || DEFAULT_FETCH_TIMEOUT_MS;
	const maxBytes = options.maxBytes || MAX_RESPONSE_BYTES;

	let currentUrl = rawUrl;
	let hops = 0;

	while (hops <= MAX_REDIRECTS) {
		await validatePublicUrl(currentUrl, dnsLookup);

		const controller = new AbortController();
		const timer = setTimeout(
			() => controller.abort(new Error(`Source fetch timed out after ${timeoutMs}ms`)),
			timeoutMs,
		);

		let response;
		try {
			response = await fetchImpl(currentUrl, {
				method: "GET",
				redirect: "manual",
				headers: {
					"User-Agent": "LavoroResearchBot/1.0 (+https://lavoro.umeshshah.in)",
					Accept: "text/html, text/plain, application/xhtml+xml;q=0.9",
				},
				signal: controller.signal,
			});
		} finally {
			clearTimeout(timer);
		}

		if (response.status >= 300 && response.status < 400) {
			const location = response.headers?.get?.("location");
			if (!location) {
				throw Object.assign(new Error("Redirect response missing Location header."), {
					statusCode: 502,
				});
			}
			currentUrl = new URL(location, currentUrl).toString();
			hops += 1;
			continue;
		}

		if (!response.ok) {
			throw Object.assign(new Error(`Source returned HTTP ${response.status}`), {
				statusCode: response.status,
			});
		}

		const contentType = String(response.headers?.get?.("content-type") || "").toLowerCase();
		if (
			contentType &&
			!contentType.includes("text/") &&
			!contentType.includes("html") &&
			!contentType.includes("xml") &&
			!contentType.includes("json")
		) {
			throw Object.assign(new Error(`Unsupported content type: ${contentType}`), {
				statusCode: 415,
			});
		}

		const { text: rawBody, truncated } = await readBoundedBody(response, maxBytes);
		const isHtml = contentType.includes("html") || /<html|<body|<head/i.test(rawBody);
		const extracted = isHtml
			? extractReadableContentFromHtml(rawBody)
			: { title: "", publishedAt: null, text: rawBody.replace(/\s+/g, " ").trim().slice(0, MAX_EXTRACTED_CHARS) };

		return {
			url: currentUrl,
			title: extracted.title,
			publishedAt: extracted.publishedAt,
			extractedText: extracted.text,
			truncated,
		};
	}

	throw Object.assign(new Error("Too many HTTP redirects."), {
		statusCode: 502,
		code: "SSRF_TOO_MANY_REDIRECTS",
	});
}

module.exports = {
	isPrivateIp,
	isDisallowedHostname,
	validatePublicUrl,
	extractReadableContentFromHtml,
	safeFetchUrl,
};
