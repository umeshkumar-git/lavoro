const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const { verifyToken } = require("../services/authService");

function createRateLimiter({
	windowMs = 60_000,
	max = 40,
	message = "Too many requests. Please slow down and try again shortly.",
	keyGenerator = (req) => req.ip || req.headers["x-forwarded-for"] || "unknown",
} = {}) {
	const buckets = new Map();

	return function rateLimiter(req, res, next) {
		const key = keyGenerator(req);
		const now = Date.now();
		if (buckets.size > 5000) {
			for (const [k, b] of buckets.entries()) {
				if (now > b.resetAt) buckets.delete(k);
			}
		}
		const bucket = buckets.get(key) || { count: 0, resetAt: now + windowMs };

		if (now > bucket.resetAt) {
			bucket.count = 0;
			bucket.resetAt = now + windowMs;
		}

		bucket.count += 1;
		buckets.set(key, bucket);

		res.setHeader("X-RateLimit-Limit", max);
		res.setHeader("X-RateLimit-Remaining", Math.max(0, max - bucket.count));
		res.setHeader("X-RateLimit-Reset", Math.ceil(bucket.resetAt / 1000));

		if (bucket.count > max) {
			return res.status(429).json({
				success: false,
				message,
			});
		}

		return next();
	};
}

const authRateLimiter = createRateLimiter({
	windowMs: 60_000,
	max: process.env.AUTH_RATE_LIMIT_MAX ? Number(process.env.AUTH_RATE_LIMIT_MAX) : 5,
	message: "Too many login attempts. Please wait a minute before trying again.",
});

function getAiRateLimitMax() {
	if (process.env.AI_RATE_LIMIT_PER_MIN) {
		const parsed = Number(process.env.AI_RATE_LIMIT_PER_MIN);
		if (!Number.isNaN(parsed) && parsed > 0) return parsed;
	}
	return 20;
}

function getAiRateLimitKey(req) {
	if (req.user?.id) return `user:${req.user.id}`;
	if (req.user?.sub) return `user:${req.user.sub}`;
	const authHeader = req.headers?.authorization;
	if (authHeader && authHeader.startsWith("Bearer ")) {
		try {
			const payload = verifyToken(authHeader.slice(7));
			if (payload?.sub) {
				req.user = req.user || {
					id: payload.sub,
					email: payload.email,
					role: payload.role,
				};
				return `user:${payload.sub}`;
			}
		} catch {
			// fall back to IP
		}
	}
	const rawIp =
		req.ip ||
		req.headers?.["x-forwarded-for"] ||
		req.socket?.remoteAddress ||
		"127.0.0.1";
	const ip = typeof rawIp === "string" ? rawIp.split(",")[0].trim() : "127.0.0.1";
	return `ip:${ipKeyGenerator(ip)}`;
}

function createAiRateLimiter(options = {}) {
	return rateLimit({
		windowMs: 60 * 1000,
		limit: options.limit !== undefined ? options.limit : getAiRateLimitMax,
		standardHeaders: true,
		legacyHeaders: false,
		validate: { default: false },
		keyGenerator: options.keyGenerator || getAiRateLimitKey,
		handler: (req, res, next, opts) => {
			res.status(opts.statusCode).json({
				success: false,
				error: "Too many AI requests. Please slow down and try again.",
				message: "Too many AI requests. Please slow down and try again.",
			});
		},
		...options,
	});
}

const aiRateLimiter = createAiRateLimiter();

module.exports = {
	createRateLimiter,
	authRateLimiter,
	createAiRateLimiter,
	aiRateLimiter,
	getAiRateLimitKey,
	getAiRateLimitMax,
};
