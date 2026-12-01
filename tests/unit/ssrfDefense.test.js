"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
	validatePublicUrl,
	safeFetchUrl,
	extractReadableContentFromHtml,
} = require("../../backend/src/services/search/safeFetcher");

test("SSRF Defense: blocks localhost, private IPv4/IPv6, metadata IPs, and disallowed protocols", async () => {
	const blockedUrls = [
		"http://localhost:10000/api/health",
		"https://sub.localhost/secret",
		"http://service.internal/admin",
		"http://printer.local/",
		"http://127.0.0.1:8080/",
		"http://10.0.0.1/internal",
		"http://172.16.0.5/internal",
		"http://172.31.255.10/internal",
		"http://192.168.1.1/router",
		"http://169.254.169.254/latest/meta-data/",
		"http://0.0.0.0/",
		"http://[::1]/",
		"http://[fc00::1]/",
		"http://[fd12:3456::1]/",
		"http://[fe80::1]/",
		"http://[::ffff:127.0.0.1]/",
		"file:///etc/passwd",
		"ftp://example.com/file.txt",
		"javascript:alert(1)",
		"https://admin:secret@example.com/",
	];

	for (const url of blockedUrls) {
		await assert.rejects(
			() => validatePublicUrl(url, async () => [{ address: "93.184.216.34", family: 4 }]),
			(err) => err && (err.statusCode === 400 || err.statusCode === 403),
			`Expected blocked SSRF rejection for ${url}`,
		);
	}
});

test("SSRF Defense: blocks DNS rebinding resolving to private IP", async () => {
	await assert.rejects(
		() =>
			validatePublicUrl("https://evil-rebind.example.com/data", async () => [
				{ address: "10.20.30.40", family: 4 },
			]),
		(err) => err.code === "SSRF_DNS_PRIVATE_IP",
	);
});

test("SSRF Defense: re-validates redirects and blocks redirect to loopback", async () => {
	const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
	const mockFetch = async () => ({
		status: 302,
		ok: false,
		headers: new Map([["location", "http://127.0.0.1:10000/api/health"]]),
	});

	await assert.rejects(
		() =>
			safeFetchUrl("https://example.com/start", {
				dnsLookup: publicDns,
				fetchImpl: mockFetch,
			}),
		(err) => err.code === "SSRF_PRIVATE_HOST",
	);
});

test("SSRF Defense: enforces response size limit and extracts sanitized readable HTML", async () => {
	const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
	const htmlPayload = `
		<html>
			<head>
				<title>AI Research Update &amp; Benchmarks</title>
				<meta property="article:published_time" content="2026-11-28" />
				<style>body { color: red; }</style>
				<script>window.__hack = true;</script>
			</head>
			<body>
				<h1>Heading</h1>
				<p>Reliable synthesis relies on verifiable citations.</p>
			</body>
		</html>
	`;

	const encoder = new TextEncoder();
	const bytes = encoder.encode(htmlPayload);
	const mockFetch = async () => ({
		status: 200,
		ok: true,
		headers: { get: () => "text/html; charset=utf-8" },
		body: {
			getReader() {
				let sent = false;
				return {
					async read() {
						if (!sent) {
							sent = true;
							return { done: false, value: bytes };
						}
						return { done: true, value: undefined };
					},
					async cancel() {},
				};
			},
		},
	});

	const res = await safeFetchUrl("https://example.com/article", {
		dnsLookup: publicDns,
		fetchImpl: mockFetch,
		maxBytes: 180,
	});

	assert.equal(res.truncated, true);
	assert.ok(!res.extractedText.includes("window.__hack"));

	const parsed = extractReadableContentFromHtml(htmlPayload);
	assert.equal(parsed.title, "AI Research Update & Benchmarks");
	assert.equal(parsed.publishedAt, "2026-11-28");
	assert.match(parsed.text, /Reliable synthesis relies on verifiable citations/);
	assert.ok(!parsed.text.includes("window.__hack"));
	assert.ok(!parsed.text.includes("color: red"));
});
