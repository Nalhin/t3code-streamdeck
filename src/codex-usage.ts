import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { fetchUsage, toSeverity, type UsageLimit, type UsageResult } from "./usage";

interface CodexWindowResponse {
	used_percent: number;
	limit_window_seconds: number;
	reset_at?: number | null;
	reset_after_seconds?: number | null;
}

interface CodexUsageResponse {
	rate_limit?: {
		limit_reached?: boolean;
		primary_window?: CodexWindowResponse | null;
		secondary_window?: CodexWindowResponse | null;
	} | null;
}

interface CodexAuth {
	auth_mode?: string;
	tokens?: { access_token?: string; account_id?: string } | null;
}

const usageUrl = "https://chatgpt.com/backend-api/wham/usage";
const authPath = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "auth.json");

async function readAuth(): Promise<CodexAuth | null> {
	try {
		return JSON.parse(await readFile(authPath, "utf8")) as CodexAuth;
	} catch {
		return null;
	}
}

function windowLabel(seconds: number): string {
	const hours = Math.round(seconds / 3600);
	if (hours === 168) return "Week";
	if (hours >= 672 && hours <= 744) return "Month";
	return hours >= 24 && hours % 24 === 0 ? `${hours / 24}d` : `${hours}h`;
}

function toLimit(window: CodexWindowResponse, isLimitReached: boolean, fetchedAt: number): UsageLimit {
	const resetsAt = window.reset_at ? window.reset_at * 1000 : window.reset_after_seconds ? fetchedAt + window.reset_after_seconds * 1000 : null;
	return {
		label: windowLabel(window.limit_window_seconds),
		percent: window.used_percent,
		severity: isLimitReached && window.used_percent >= 100 ? "critical" : toSeverity(null, window.used_percent),
		resetsAt,
		windowMs: window.limit_window_seconds * 1000,
	};
}

export async function fetchCodexUsage(): Promise<UsageResult> {
	const auth = await readAuth();
	if (auth === null || !auth.tokens?.access_token) return { isOk: false, message: "No Codex login" };
	if (auth.auth_mode !== "chatgpt") return { isOk: false, message: "API key login" };
	const headers: Record<string, string> = { Authorization: `Bearer ${auth.tokens.access_token}` };
	if (auth.tokens.account_id) headers["ChatGPT-Account-Id"] = auth.tokens.account_id;
	const result = await fetchUsage(usageUrl, headers);
	if (!result.isOk) return result;
	const rateLimit = (result.body as CodexUsageResponse).rate_limit;
	const fetchedAt = Date.now();
	const windows = [rateLimit?.primary_window, rateLimit?.secondary_window].filter((window): window is CodexWindowResponse => !!window);
	return { isOk: true, limits: windows.map((window) => toLimit(window, rateLimit?.limit_reached ?? false, fetchedAt)) };
}
