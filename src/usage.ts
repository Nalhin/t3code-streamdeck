export type UsageSeverity = "normal" | "warning" | "critical";

export interface UsageLimit {
	label: string;
	percent: number;
	severity: UsageSeverity;
	resetsAt: number | null;
	windowMs: number | null;
}

export interface DailyValue {
	day: number;
	value: number;
}

export type Loadable<T> = { kind: "loading" } | { kind: "error"; message: string } | ({ kind: "ready"; isStale: boolean } & T);

export type Result<T> = ({ isOk: true } & T) | { isOk: false; message: string };

export type UsageState = Loadable<{ limits: UsageLimit[] }>;

export type UsageResult = Result<{ limits: UsageLimit[] }>;

export type HistoryState = Loadable<{ days: DailyValue[] }>;

export function toSeverity(severity: string | null, percent: number): UsageSeverity {
	if (severity === "normal" || severity === "warning" || severity === "critical") return severity;
	if (percent >= 90) return "critical";
	return percent >= 75 ? "warning" : "normal";
}

export async function fetchUsage(url: string, headers: Record<string, string>): Promise<{ isOk: true; body: unknown } | { isOk: false; message: string }> {
	try {
		const response = await fetch(url, { headers: { ...headers, "User-Agent": "t3code-streamdeck/0.1" }, signal: AbortSignal.timeout(10_000) });
		if (response.status === 401 || response.status === 403) return { isOk: false, message: "Login expired" };
		if (!response.ok) return { isOk: false, message: `Error ${response.status}` };
		return { isOk: true, body: await response.json() };
	} catch {
		return { isOk: false, message: "Offline" };
	}
}
