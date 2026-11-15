const js = require("@eslint/js");
const prettier = require("eslint-config-prettier");
const globals = require("globals");

module.exports = [
	{
		ignores: [
			"**/node_modules/**",
			"node_modules/**",
			"backend/node_modules/**",
			"coverage/**",
			"data/**",
			"dist/**",
			"build/**",
			"**/*.min.js",
		],
	},
	js.configs.recommended,
	prettier,
	{
		files: ["backend/**/*.js", "scripts/**/*.js", "tests/**/*.js", "*.js"],
		languageOptions: {
			ecmaVersion: 2022,
			sourceType: "commonjs",
			globals: {
				...globals.node,
				...globals.es2021,
			},
		},
		rules: {
			"no-unused-vars": [
				"error",
				{ argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
			],
			"no-console": "off",
		},
	},
	{
		files: ["frontend/**/*.js"],
		languageOptions: {
			ecmaVersion: 2022,
			sourceType: "module",
			globals: {
				...globals.browser,
				...globals.es2021,
			},
		},
		rules: {
			"no-unused-vars": [
				"error",
				{ argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
			],
			"no-console": "off",
		},
	},
	{
		files: ["tests/e2e/**/*.js"],
		languageOptions: {
			globals: {
				...globals.browser,
			},
		},
	},
];
