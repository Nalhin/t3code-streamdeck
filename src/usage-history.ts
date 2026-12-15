import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { dayIndexOf, dayStarts, trendDayCount } from "./days";
import type { Provider } from "./providers";
import { t3UserDataDir } from "./t3-state";
import type { DailyValue, Result } from "./usage";

interface TokenRates {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cacheWrite1h: number;
}

interface SpeedRates extends TokenRates {
	fast: TokenRates | null;
	ultrafast: TokenRates | null;
}

interface ModelRates extends SpeedRates {
	tiers: { thresholdTokens: number; rates: SpeedRates }[];
}

type Speed = "standard" | "fast" | "ultrafast";
type RateEntry = Record<string, unknown>;
type ScanRow = [number, number, number, number, number, number, number, number, string | null, number | null, number, number | null, ...unknown[]];

interface ScanFile {
	p: string;
	r?: ScanRow[];
	t?: ScanRow[];
}

interface ScanCache {
	files: Record<string, ScanFile>;
	models: string[];
}

export type HistoryMetric = "spending" | "tokens";

export type UsageHistory = Record<HistoryMetric, Record<Provider, DailyValue[]>>;

const speeds: Speed[] = ["standard", "fast", "ultrafast"];
const tierPattern = /^input_cost_per_token_above_(\d{1,7})k_tokens(?:_priority|_ultrafast)?$/;
const genericModels = new Set(["<synthetic>", "synthetic", "opus", "sonnet", "haiku", "fable"]);
const scanCachePattern = /^usage-scan-cache(-v\d+)?\.json$/;
const ratesPath = join(t3UserDataDir, "usage-model-rates.json");
let lastResult: { key: string; history: UsageHistory } | null = null;

function finite(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readTokenRates(entry: RateEntry, suffix: string, base?: TokenRates, fallbackOutput?: number): TokenRates | null {
	const input = finite(entry[`input_cost_per_token${suffix}`]);
	const output = finite(entry[`output_cost_per_token${suffix}`]) ?? fallbackOutput ?? null;
	if (input === null || output === null) return null;
	const cacheRate = (key: string, field: keyof TokenRates, fallback = input) =>
		finite(entry[`${key}${suffix}`]) ?? (base !== undefined && base.input > 0 ? (base[field] / base.input) * input : fallback);
	const cacheWrite = cacheRate("cache_creation_input_token_cost", "cacheWrite");
	return {
		input,
		output,
		cacheRead: cacheRate("cache_read_input_token_cost", "cacheRead"),
		cacheWrite,
		cacheWrite1h: cacheRate("cache_creation_input_token_cost_above_1hr", "cacheWrite1h", cacheWrite),
	};
}

function scaleRates(rates: TokenRates, factor: number): TokenRates {
	return {
		input: rates.input * factor,
		output: rates.output * factor,
		cacheRead: rates.cacheRead * factor,
		cacheWrite: rates.cacheWrite * factor,
		cacheWrite1h: rates.cacheWrite1h * factor,
	};
}

function fastMultiplier(entry: RateEntry): number | null {
	const specific = entry.provider_specific_entry;
	const multiplier = typeof specific === "object" && specific !== null ? finite((specific as RateEntry).fast) : null;
	return multiplier !== null && multiplier > 0 ? multiplier : null;
}

function readSpeedRates(entry: RateEntry, rates: TokenRates, suffix = ""): SpeedRates {
	const multiplier = fastMultiplier(entry);
	return {
		...rates,
		fast: multiplier === null ? readTokenRates(entry, `${suffix}_priority`, rates) : scaleRates(rates, multiplier),
		ultrafast: readTokenRates(entry, `${suffix}_ultrafast`, rates),
	};
}

function toModelRates(entry: RateEntry): ModelRates | null {
	const base = readTokenRates(entry, "");
	if (base === null) return null;
	const thresholds = new Set(Object.keys(entry).flatMap((key) => tierPattern.exec(key)?.[1] ?? []));
	const tiers = [...thresholds]
		.map((threshold) => {
			const suffix = `_above_${threshold}k_tokens`;
			const rates = readTokenRates(entry, suffix, base, base.output) ?? base;
			return { thresholdTokens: Number(threshold) * 1000, rates: readSpeedRates(entry, rates, suffix) };
		})
		.sort((left, right) => right.thresholdTokens - left.thresholdTokens);
	return { ...readSpeedRates(entry, base), tiers };
}

function createRateLookup(document: Record<string, unknown>): (model: string) => ModelRates | null {
	const entries = new Map<string, RateEntry>();
	Object.entries(document).forEach(([name, entry]) => {
		if (typeof entry === "object" && entry !== null) entries.set(name.trim().toLowerCase(), entry as RateEntry);
	});
	const resolved = new Map<string, ModelRates | null>();
	return (model) => {
		const key = model.trim().toLowerCase().replace(/\[.*$/, "");
		const bare = key.slice(key.lastIndexOf("/") + 1);
		if (bare.length === 0 || genericModels.has(bare)) return null;
		if (!resolved.has(key)) {
			const entry = entries.get(key) ?? entries.get(bare);
			resolved.set(key, entry === undefined ? null : toModelRates(entry));
		}
		return resolved.get(key) ?? null;
	};
}

function ratesAt(model: ModelRates, speed: Speed, promptTokens: number): TokenRates {
	const tier = model.tiers.find((candidate) => promptTokens > candidate.thresholdTokens)?.rates;
	if (speed === "standard") return tier ?? model;
	return tier?.[speed] ?? model[speed] ?? tier ?? model;
}

function rowCost(row: ScanRow, models: string[], lookup: (model: string) => ModelRates | null): number {
	const [, modelIndex, , uncached, cached, cacheWrite, output, , , reportedCost, speedIndex, rateModelIndex] = row;
	if (reportedCost !== null && Number.isFinite(reportedCost)) return reportedCost;
	const rates = (rateModelIndex === null ? null : lookup(models[rateModelIndex])) ?? lookup(models[modelIndex]);
	if (rates === null) return 0;
	const cacheWrite1h = Math.min(finite(row[13]) ?? 0, cacheWrite);
	const modelCalls = Math.max(1, finite(row[14]) ?? 1);
	const applied = ratesAt(rates, speeds[speedIndex] ?? "standard", (uncached + cached + cacheWrite) / modelCalls);
	return (
		uncached * applied.input +
		cached * applied.cacheRead +
		(cacheWrite - cacheWrite1h) * applied.cacheWrite +
		cacheWrite1h * applied.cacheWrite1h +
		output * applied.output
	);
}

function toProviderKey(provider: string): Provider | null {
	if (provider === "claude") return "claude";
	return provider === "codex" ? "codex" : null;
}

function emptyTotals(): Record<Provider, number[]> {
	return { claude: Array(trendDayCount).fill(0), codex: Array(trendDayCount).fill(0) };
}

function sumDailyUsage(cache: ScanCache, lookup: (model: string) => ModelRates | null, starts: number[]): UsageHistory {
	const costs = emptyTotals();
	const tokens = emptyTotals();
	const seenKeys = new Set<string>();
	Object.values(cache.files).forEach((file) => {
		const provider = toProviderKey(file.p);
		if (provider === null) return;
		[...(file.r ?? []), ...(file.t ?? [])].forEach((row) => {
			const dayIndex = dayIndexOf(starts, row[0]);
			if (dayIndex === null) return;
			const dedupeKey = row[8];
			if (dedupeKey !== null) {
				if (seenKeys.has(dedupeKey)) return;
				seenKeys.add(dedupeKey);
			}
			costs[provider][dayIndex] += rowCost(row, cache.models, lookup);
			tokens[provider][dayIndex] += row[3] + row[4] + row[5] + row[6];
		});
	});
	const toDays = (values: number[]) => values.map((value, index) => ({ day: starts[index], value }));
	const toHistory = (totals: Record<Provider, number[]>) => ({ claude: toDays(totals.claude), codex: toDays(totals.codex) });
	return { spending: toHistory(costs), tokens: toHistory(tokens) };
}

async function newestScanCache(): Promise<{ path: string; mtimeMs: number } | null> {
	const names = (await readdir(t3UserDataDir)).filter((name) => scanCachePattern.test(name));
	const candidates = await Promise.all(names.map(async (name) => ({ path: join(t3UserDataDir, name), mtimeMs: (await stat(join(t3UserDataDir, name))).mtimeMs })));
	return candidates.sort((left, right) => right.mtimeMs - left.mtimeMs)[0] ?? null;
}

async function readRateDocument(): Promise<{ document: Record<string, unknown>; mtimeMs: number }> {
	try {
		const [content, info] = await Promise.all([readFile(ratesPath, "utf8"), stat(ratesPath)]);
		const parsed = JSON.parse(content) as { document?: Record<string, unknown> };
		return { document: parsed.document ?? {}, mtimeMs: info.mtimeMs };
	} catch {
		return { document: {}, mtimeMs: 0 };
	}
}

export async function fetchUsageHistory(): Promise<Result<{ history: UsageHistory }>> {
	try {
		const scanCache = await newestScanCache();
		if (scanCache === null) return { isOk: false, message: "No T3 usage data" };
		const ratesInfo = await stat(ratesPath).catch(() => null);
		const starts = dayStarts(Date.now());
		const key = `${scanCache.path}:${scanCache.mtimeMs}:${ratesInfo?.mtimeMs ?? 0}:${starts[0]}`;
		if (lastResult?.key === key) return { isOk: true, history: lastResult.history };
		const [cache, rates] = await Promise.all([readFile(scanCache.path, "utf8").then((content) => JSON.parse(content) as ScanCache), readRateDocument()]);
		const history = sumDailyUsage(cache, createRateLookup(rates.document), starts);
		lastResult = { key, history };
		return { isOk: true, history };
	} catch {
		return { isOk: false, message: "No T3 usage data" };
	}
}
