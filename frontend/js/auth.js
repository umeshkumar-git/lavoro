/**
 * Lavoro — Authentication & User Profile Management
 * Handles user login/logout, session resets, demo access,
 * and profile synchronization with the backend.
 */

import {
	apiGet,
	apiPost,
	clearTokens,
	getAccessToken,
	getRefreshToken,
	setTokens,
} from "./api.js";

let currentUser = null;

let userProfile = {
	name: "Umesh Kumar",
	role: "Professional",
	goal: "Execute daily priorities efficiently and maintain focus",
	workingHours: "09:00 - 18:00",
	timezone: "Asia/Kolkata",
};

export function getAuthUser() {
	return currentUser;
}

export function getUserProfile() {
	return userProfile;
}

export function updateAuthUI() {
	const sessionCode = document.getElementById("activeSessionCode");
	if (sessionCode) {
		sessionCode.textContent = currentUser
			? `${currentUser.email} (${currentUser.role || "user"})`
			: "lavoro-guest";
	}

	const demoLoginBtn = document.getElementById("demoLoginBtn");
	if (demoLoginBtn) {
		demoLoginBtn.textContent = currentUser
			? `Signed in (${currentUser.role})`
			: "Demo Admin Sign-in";
	}
}

export async function initAuth() {
	window.addEventListener("auth:expired", () => {
		currentUser = null;
		updateAuthUI();
	});

	window.addEventListener("auth:refreshed", () => {
		if (!currentUser && getAccessToken()) {
			syncCurrentUser();
		}
	});

	if (getAccessToken()) {
		await syncCurrentUser();
	} else {
		updateAuthUI();
	}
}

async function syncCurrentUser() {
	try {
		const res = await apiGet("/api/auth/me");
		if (res.user) {
			currentUser = res.user;
		}
	} catch {
		currentUser = null;
	} finally {
		updateAuthUI();
	}
}

export async function login(email, password) {
	const res = await apiPost("/api/auth/login", { email, password });
	const accessToken = res.token || res.tokens?.accessToken;
	const refreshToken = res.refreshToken || res.tokens?.refreshToken;
	if (res.success && accessToken) {
		setTokens(accessToken, refreshToken);
		currentUser = res.user || { email, role: "user" };
		updateAuthUI();
	}
	return res;
}

export async function logout() {
	const refreshToken = getRefreshToken();
	if (refreshToken) {
		try {
			await apiPost("/api/auth/logout", { refreshToken });
		} catch {
			// Best-effort logout notification
		}
	}
	clearTokens();
	currentUser = null;
	updateAuthUI();
}

export async function handleDemoLogin(showToast, closeModal) {
	try {
		const res = await login(
			"admin@example.com",
			"dev-seed-password-do-not-use-in-prod",
		);
		if (res.success) {
			if (showToast) showToast("Authenticated as System Admin.");
			if (closeModal) closeModal("settingsModal");
		}
	} catch (err) {
		console.error("Lavoro: Demo login failed:", err);
		if (showToast) showToast("Demo login failed.");
	}
}

export function handleResetSession() {
	clearTokens();
	localStorage.removeItem("lavoroSessionId");
	localStorage.removeItem("lavoro-active-conversation-id");
	location.reload();
}

export function updateGreetingHeading() {
	const hour = new Date().getHours();
	let period = "evening";
	if (hour >= 5 && hour < 12) period = "morning";
	else if (hour >= 12 && hour < 17) period = "afternoon";

	const firstName = (userProfile?.name || "Umesh").split(" ")[0];
	const heading = document.getElementById("greetingHeading");
	const sub = document.getElementById("greetingSubheading");

	if (heading) heading.textContent = `Good ${period}, ${firstName}.`;
	if (sub) sub.textContent = "What would you like to accomplish today?";

	const initials = (userProfile?.name || "UK")
		.split(" ")
		.map((n) => n[0])
		.join("")
		.toUpperCase()
		.slice(0, 2);
	const avatarEl = document.getElementById("avatarInitials");
	if (avatarEl) avatarEl.textContent = initials;
}

export function populateProfileForm() {
	const nameInput = document.getElementById("profileName");
	const roleInput = document.getElementById("profileRole");
	const goalInput = document.getElementById("profileGoal");
	const hoursInput = document.getElementById("profileWorkingHours");

	if (nameInput) nameInput.value = userProfile.name || "";
	if (roleInput) roleInput.value = userProfile.role || "";
	if (goalInput) goalInput.value = userProfile.goal || "";
	if (hoursInput) hoursInput.value = userProfile.workingHours || "";
}

export async function loadProfile() {
	try {
		const res = await apiGet("/api/profile");
		if (res.success && res.profile) {
			userProfile = res.profile;
			updateGreetingHeading();
			populateProfileForm();
		}
	} catch (error) {
		console.warn("Lavoro: Profile endpoint unavailable, using defaults:", error);
	}
}

export async function handleSaveProfile(e, showToast, closeModal) {
	e.preventDefault();
	const name = document.getElementById("profileName")?.value?.trim();
	const role = document.getElementById("profileRole")?.value?.trim();
	const goal = document.getElementById("profileGoal")?.value?.trim();
	const workingHours = document.getElementById("profileWorkingHours")?.value?.trim();

	try {
		const res = await apiPost("/api/profile", {
			name,
			role,
			goal,
			workingHours,
		});
		if (res.success && res.profile) {
			userProfile = res.profile;
			updateGreetingHeading();
			populateProfileForm();
			if (closeModal) closeModal("settingsModal");
			if (showToast) showToast("Profile settings updated.");
		}
	} catch (err) {
		console.error("Lavoro: Error updating profile:", err);
		if (showToast) showToast("Could not update profile.");
	}
}
