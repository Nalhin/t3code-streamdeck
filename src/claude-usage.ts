import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { fetchUsage, toSeverity, type UsageLimit, type UsageResult } from "./usage";

interface ClaudeLimitResponse {
	group: string;
	percent: number;
	severity: string | null;
	resets_at: string | null;
	scope: unknown;
}

interface ClaudeWindowResponse {
	utilization: number;
	resets_at: string | null;
}

interface ClaudeUsageResponse {
	limits?: ClaudeLimitResponse[] | null;
	five_hour?: ClaudeWindowResponse | null;
	seven_day?: ClaudeWindowResponse | null;
}

const execFileAsync = promisify(execFile);
const sessionWindowMs = 5 * 3_600_000;
const weeklyWindowMs = 7 * 86_400_000;
const usageUrl = "https://api.anthropic.com/api/oauth/usage";
const keychainService = "Claude Code-credentials";

async function readAccessToken(): Promise<string | null> {
	try {
		const { stdout } = await execFileAsync("security", ["find-generic-password", "-s", keychainService, "-w"], { timeout: 5000 });
		const credentials = JSON.parse(stdout) as { claudeAiOauth?: { accessToken?: string } };
		return credentials.claudeAiOauth?.accessToken?.trim() || null;
	} catch {
		return null;
	}
}

function parseTime(value: string | null | undefined): number | null {
	return value ? Date.parse(value) : null;
}

function toLimits(response: ClaudeUsageResponse): UsageLimit[] {
	const accountLimits = (response.limits ?? []).filter((limit) => limit.scope === null);
	if (accountLimits.length > 0)
		return accountLimits.map((limit) => ({
			label: limit.group === "session" ? "5h" : "Week",
			percent: limit.percent,
			severity: toSeverity(limit.severity, limit.percent),
			resetsAt: parseTime(limit.resets_at),
			windowMs: limit.group === "session" ? sessionWindowMs : weeklyWindowMs,
		}));
	const windows: [string, number, ClaudeWindowResponse | null | undefined][] = [
		["5h", sessionWindowMs, response.five_hour],
		["Week", weeklyWindowMs, response.seven_day],
	];
	return windows.flatMap(([label, windowMs, window]) =>
		window
			? [{ label, percent: window.utilization, severity: toSeverity(null, window.utilization), resetsAt: parseTime(window.resets_at), windowMs }]
			: [],
	);
}

export async function fetchClaudeUsage(): Promise<UsageResult> {
	const accessToken = await readAccessToken();
	if (accessToken === null) return { isOk: false, message: "No Claude login" };
	const result = await fetchUsage(usageUrl, { Authorization: `Bearer ${accessToken}`, "anthropic-beta": "oauth-2025-04-20" });
	return result.isOk ? { isOk: true, limits: toLimits(result.body as ClaudeUsageResponse) } : result;
}
