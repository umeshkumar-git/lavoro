const path = require("path");

function requireJwtSecret() {
	const secret = process.env.JWT_SECRET;

	if (process.env.NODE_ENV === "production") {
		if (!secret) {
			throw new Error("JWT_SECRET must be set in production.");
		}
		if (secret.length < 32) {
			throw new Error("JWT_SECRET must be at least 32 characters long in production.");
		}
		return secret;
	}

	if (secret) return secret;

	console.warn(
		"⚠️  JWT_SECRET not set — using an insecure dev-only fallback.",
	);
	return "lavoro-dev-secret-DO-NOT-USE-IN-PROD";
}

const config = {
	appName: "Lavoro: Personal Daily Assistant",
	port: Number(process.env.PORT || 10000),
	projectRoot: path.resolve(__dirname, "../../.."),
	frontendDir: path.resolve(__dirname, "../../../frontend"),
	jwt: {
		secret: requireJwtSecret(),
		accessTtl: process.env.JWT_ACCESS_TTL || "15m",
		refreshTtl: process.env.JWT_REFRESH_TTL || "7d",
	},
	redis: {
		url: process.env.REDIS_URL || "redis://localhost:6379",
	},
	db: {
		url: process.env.DATABASE_URL || "",
		path: process.env.SQLITE_PATH || "",
	},
	enableProjectTools:
		process.env.ENABLE_PROJECT_TOOLS !== undefined
			? process.env.ENABLE_PROJECT_TOOLS === "true"
			: process.env.NODE_ENV !== "production",
	allowedOrigins: new Set([
		"https://lavoro.umeshshah.in",
		"https://umeshshah.in",
		"https://www.umeshshah.in",
		"https://api.lavoro.umeshshah.in",
	]),
};

config.requireJwtSecret = requireJwtSecret;

module.exports = config;
