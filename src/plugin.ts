import { execFile } from "node:child_process";

import streamDeck, { type Action, type DialAction, type KeyAction } from "@elgato/streamdeck";
import type { JsonObject } from "@elgato/utils";

import {
	ClaudeUsageDial,
	CodexUsageDial,
	DoneDial,
	SummaryDial,
	ThreadKey,
	claudeUsageDialUuid,
	codexUsageDialUuid,
	doneDialUuid,
	summaryDialUuid,
	threadKeyUuid,
} from "./actions";
import { fetchClaudeUsage } from "./claude-usage";
import { fetchCodexUsage } from "./codex-usage";
import { doneMetrics, renderDoneDial, renderHistoryDial, renderQueueDial, renderUsageOptIn, renderSummaryDial, renderThreadKey, renderUsageDial, toBase64DataUrl, toDataUrl } from "./render";
import { fetchUsageHistory, type HistoryMetric, type UsageHistory } from "./usage-history";
import { attentionQueue, combineSnapshots, readDoneStats, readSnapshot, type DoneStats, type T3Snapshot, type ThreadSnapshot } from "./t3-state";
import type { Provider } from "./providers";
import { Remotes } from "./remotes";
import type { HistoryState, Loadable, Result, UsageLimit } from "./usage";

type AnyAction = Action<JsonObject>;
type AnyKeyAction = KeyAction<JsonObject>;
type AnyDialAction = DialAction<JsonObject>;

interface SummarySelection {
	position: number;
	size: number;
	movedAt: number;
}

interface Poller<T> {
	state: () => Loadable<T>;
	refresh: (isForced: boolean) => void;
}

interface UsageDial {
	action: ClaudeUsageDial | CodexUsageDial;
	uuid: string;
	provider: Provider;
	poller: Poller<{ limits: UsageLimit[] }>;
}

interface PageSelection {
	page: number;
	movedAt: number;
}

const t3CodeBundleId = "com.t3tools.t3code";
const refreshIntervalMs = 1000;
const usageRefreshIntervalMs = 120_000;
const historyRefreshIntervalMs = 300_000;
const summaryResetMs = 20_000;
const pageResetMs = 30_000;
const historyPages: HistoryMetric[] = ["spending", "tokens"];
const usagePageCount = historyPages.length + 1;
const doneStatsTtlMs = 30_000;

const threadKey = new ThreadKey();
const summaryDial = new SummaryDial();
const doneDial = new DoneDial();
const shownImages = new Map<string, string>();
const threadLinksByAction = new Map<string, string>();
const summaryByAction = new Map<string, SummarySelection>();
const pageByAction = new Map<string, PageSelection>();
let doneStatsCache: { readAt: number; stats: DoneStats | null } | null = null;
let enabledUsageProviders = new Set<Provider>();
const loggedErrors = new Set<string>();
let tick = 0;

function logError(message: string): void {
	if (loggedErrors.has(message)) return;
	loggedErrors.add(message);
	streamDeck.logger.error(message);
}

const remotes = new Remotes(logError);

function readLocalSnapshot(): T3Snapshot | null {
	try {
		return readSnapshot();
	} catch (error) {
		logError(`Could not read T3 Code state: ${error instanceof Error ? error.message : String(error)}`);
		return null;
	}
}

function readAllSnapshots(): T3Snapshot | null {
	remotes.refresh();
	return combineSnapshots(
		readLocalSnapshot(),
		remotes.threads(),
		remotes.statuses().some((remote) => remote.isOnline),
	);
}

function visibleKeys(actions: Iterable<AnyAction>): AnyKeyAction[] {
	return [...actions].filter((candidate): candidate is AnyKeyAction => candidate.isKey() && !candidate.isInMultiAction());
}

function visibleDials(actions: Iterable<AnyAction>): AnyDialAction[] {
	return [...actions].filter((candidate): candidate is AnyDialAction => candidate.isDial());
}

function comparePositions(left: AnyKeyAction | AnyDialAction, right: AnyKeyAction | AnyDialAction): number {
	return (
		left.device.id.localeCompare(right.device.id) ||
		(left.coordinates?.row ?? 0) - (right.coordinates?.row ?? 0) ||
		(left.coordinates?.column ?? 0) - (right.coordinates?.column ?? 0)
	);
}

function groupByDevice<T extends AnyKeyAction | AnyDialAction>(actions: T[]): [string, T[]][] {
	const groups = new Map<string, T[]>();
	actions.forEach((action) => groups.set(action.device.id, [...(groups.get(action.device.id) ?? []), action]));
	return [...groups.entries()];
}

function showKeyImage(key: AnyKeyAction, svg: string): void {
	if (shownImages.get(key.id) === svg) return;
	shownImages.set(key.id, svg);
	void key.setImage(toDataUrl(svg));
}

function showDialImage(dial: AnyDialAction, svg: string): void {
	if (shownImages.get(dial.id) === svg) return;
	shownImages.set(dial.id, svg);
	void dial.setFeedback({ canvas: toBase64DataUrl(svg) });
}

function threadLink(environmentId: string, threadId: string): string {
	return `t3code://threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
}

function rememberThreadLink(actionId: string, thread: ThreadSnapshot | undefined): void {
	if (thread !== undefined) threadLinksByAction.set(actionId, threadLink(thread.environmentId, thread.id));
	else threadLinksByAction.delete(actionId);
}

function openThread(link: string | undefined): void {
	execFile("open", link === undefined ? ["-b", t3CodeBundleId] : [link]);
}

function createPoller<T extends object>(name: string, intervalMs: number, load: () => Promise<Result<T>>): Poller<T> {
	let state: Loadable<T> = { kind: "loading" };
	let requestedAt = 0;
	let isLoading = false;
	return {
		state: () => state,
		refresh: (isForced) => {
			const now = Date.now();
			if (isLoading || (!isForced && now - requestedAt < intervalMs)) return;
			isLoading = true;
			requestedAt = now;
			void load()
				.then((result) => {
					if (result.isOk) {
						const { isOk: _, ...value } = result;
						state = { kind: "ready", isStale: false, ...value } as Loadable<T>;
						return;
					}
					logError(`Could not read ${name}: ${result.message}`);
					state = state.kind === "ready" ? { ...state, isStale: true } : { kind: "error", message: result.message };
				})
				.finally(() => {
					isLoading = false;
					renderDeck();
				});
		},
	};
}

const historyPoller = createPoller<{ history: UsageHistory }>("usage history", historyRefreshIntervalMs, fetchUsageHistory);

const usageDials: UsageDial[] = [
	{ action: new ClaudeUsageDial(), uuid: claudeUsageDialUuid, provider: "claude", poller: createPoller("Claude usage", usageRefreshIntervalMs, fetchClaudeUsage) },
	{ action: new CodexUsageDial(), uuid: codexUsageDialUuid, provider: "codex", poller: createPoller("Codex usage", usageRefreshIntervalMs, fetchCodexUsage) },
];

function renderThreadKeys(keys: AnyKeyAction[], snapshot: T3Snapshot | null, now: number): void {
	groupByDevice(keys).forEach(([, deviceKeys]) =>
		deviceKeys.forEach((key, slot) => {
			const thread = snapshot?.threads[slot];
			rememberThreadLink(key.id, thread);
			showKeyImage(key, renderThreadKey(thread, tick, now));
		}),
	);
}

function renderSummaryDials(dials: AnyDialAction[], snapshot: T3Snapshot | null, now: number): void {
	const queue = attentionQueue(snapshot?.threads ?? []);
	dials.forEach((dial) => {
		const previous = summaryByAction.get(dial.id);
		const position = previous !== undefined && now - previous.movedAt <= summaryResetMs ? Math.min(previous.position, queue.length) : 0;
		summaryByAction.set(dial.id, { position, size: queue.length, movedAt: previous?.movedAt ?? 0 });
		const thread = queue[Math.max(0, position - 1)];
		rememberThreadLink(dial.id, thread);
		showDialImage(
			dial,
			position === 0 || thread === undefined
				? renderSummaryDial(snapshot, tick)
				: renderQueueDial(thread, position - 1, queue.length, tick, now),
		);
	});
}

function historyFor(provider: Provider, metric: HistoryMetric): HistoryState {
	const state = historyPoller.state();
	return state.kind === "ready" ? { kind: "ready", isStale: state.isStale, days: state.history[metric][provider] } : state;
}

function currentPage(actionId: string, now: number): number {
	const selection = pageByAction.get(actionId);
	return selection !== undefined && now - selection.movedAt <= pageResetMs ? selection.page : 0;
}

function readDoneStatsCached(now: number): DoneStats | null {
	if (doneStatsCache !== null && now - doneStatsCache.readAt < doneStatsTtlMs) return doneStatsCache.stats;
	try {
		doneStatsCache = { readAt: now, stats: readDoneStats(now) };
	} catch (error) {
		logError(`Could not read done stats: ${error instanceof Error ? error.message : String(error)}`);
		doneStatsCache = { readAt: now, stats: null };
	}
	return doneStatsCache.stats;
}

function renderDoneDials(now: number): void {
	const dials = visibleDials(doneDial.actions);
	if (dials.length === 0) return;
	const stats = readDoneStatsCached(now);
	dials.forEach((dial) => showDialImage(dial, renderDoneDial(stats, currentPage(dial.id, now))));
}

function readEnabledProviders(settings: JsonObject): Set<Provider> {
	const value = settings.enabledUsageProviders;
	return new Set(Array.isArray(value) ? value.filter((provider): provider is Provider => provider === "claude" || provider === "codex") : []);
}

function enableUsage(usageDial: UsageDial): void {
	enabledUsageProviders = new Set([...enabledUsageProviders, usageDial.provider]);
	void streamDeck.settings.setGlobalSettings({ enabledUsageProviders: [...enabledUsageProviders] });
	usageDial.poller.refresh(true);
}

function renderLimitsPage(usageDial: UsageDial, now: number): string {
	if (!enabledUsageProviders.has(usageDial.provider)) return renderUsageOptIn(usageDial.provider, 0, usagePageCount);
	usageDial.poller.refresh(false);
	return renderUsageDial(usageDial.provider, usageDial.poller.state(), now, 0, usagePageCount);
}

function renderUsageDials(usageDial: UsageDial, now: number): void {
	const dials = visibleDials(usageDial.action.actions);
	if (dials.length === 0) return;
	historyPoller.refresh(false);
	dials.forEach((dial) => {
		const page = currentPage(dial.id, now);
		const metric = historyPages[page - 1];
		showDialImage(
			dial,
			metric === undefined ? renderLimitsPage(usageDial, now) : renderHistoryDial(usageDial.provider, metric, historyFor(usageDial.provider, metric), page, usagePageCount),
		);
	});
}

function renderDeck(): void {
	const threadKeys = visibleKeys(threadKey.actions).sort(comparePositions);
	const summaryDials = visibleDials(summaryDial.actions);
	const now = Date.now();
	if (threadKeys.length + summaryDials.length > 0) {
		const snapshot = readAllSnapshots();
		renderThreadKeys(threadKeys, snapshot, now);
		renderSummaryDials(summaryDials, snapshot, now);
	}
	usageDials.forEach((usageDial) => renderUsageDials(usageDial, now));
	renderDoneDials(now);
}

function stepSummary(actionId: string, ticks: number): void {
	const current = summaryByAction.get(actionId) ?? { position: 0, size: 0, movedAt: 0 };
	const position = Math.min(current.size, Math.max(0, current.position + ticks));
	summaryByAction.set(actionId, { ...current, position, movedAt: Date.now() });
	renderDeck();
}

function turnPage(actionId: string, ticks: number, pageCount: number): void {
	const now = Date.now();
	const page = (((currentPage(actionId, now) + ticks) % pageCount) + pageCount) % pageCount;
	pageByAction.set(actionId, { page, movedAt: now });
	renderDeck();
}

function refreshUsage(usageDial: UsageDial, actionId: string): void {
	if (currentPage(actionId, Date.now()) !== 0) historyPoller.refresh(true);
	else if (enabledUsageProviders.has(usageDial.provider)) usageDial.poller.refresh(true);
	else enableUsage(usageDial);
}

function pressAction(manifestId: string, actionId: string): void {
	const usageDial = usageDials.find((candidate) => candidate.uuid === manifestId);
	if (manifestId === threadKeyUuid || manifestId === summaryDialUuid) openThread(threadLinksByAction.get(actionId));
	else if (manifestId === doneDialUuid) openThread(undefined);
	else if (usageDial !== undefined) refreshUsage(usageDial, actionId);
}

streamDeck.actions.registerAction(threadKey);
streamDeck.actions.registerAction(summaryDial);
streamDeck.actions.registerAction(doneDial);
usageDials.forEach((usageDial) => streamDeck.actions.registerAction(usageDial.action));

streamDeck.actions.onWillAppear((ev) => {
	shownImages.delete(ev.action.id);
	setImmediate(renderDeck);
});

streamDeck.actions.onWillDisappear((ev) => {
	shownImages.delete(ev.action.id);
	threadLinksByAction.delete(ev.action.id);
	summaryByAction.delete(ev.action.id);
	pageByAction.delete(ev.action.id);
	setImmediate(renderDeck);
});

streamDeck.actions.onKeyDown((ev) => pressAction(ev.action.manifestId, ev.action.id));
streamDeck.actions.onDialDown((ev) => pressAction(ev.action.manifestId, ev.action.id));
streamDeck.actions.onTouchTap((ev) => pressAction(ev.action.manifestId, ev.action.id));

streamDeck.actions.onDialRotate((ev) => {
	if (ev.action.manifestId === summaryDialUuid) stepSummary(ev.action.id, ev.payload.ticks);
	else if (ev.action.manifestId === doneDialUuid) turnPage(ev.action.id, ev.payload.ticks, doneMetrics.length);
	else if (usageDials.some((usageDial) => usageDial.uuid === ev.action.manifestId)) turnPage(ev.action.id, ev.payload.ticks, usagePageCount);
});

function sendRemotes(message: string | null = null): void {
	const statuses = remotes.statuses().map((status) => ({ ...status }));
	void streamDeck.ui.sendToPropertyInspector({ remotes: statuses, message });
}

async function handleSettingsMessage(payload: JsonObject): Promise<void> {
	if (payload.event === "pair" && typeof payload.link === "string") {
		sendRemotes((await remotes.pair(payload.link)) ?? "Paired");
		renderDeck();
	} else if (payload.event === "remove" && typeof payload.environmentId === "string") {
		remotes.remove(payload.environmentId);
		sendRemotes();
		renderDeck();
	} else {
		remotes.refresh();
		sendRemotes();
	}
}

streamDeck.ui.onSendToPlugin<JsonObject>((ev) => void handleSettingsMessage(ev.payload));

setInterval(() => {
	tick += 1;
	renderDeck();
}, refreshIntervalMs);

streamDeck.settings.onDidReceiveGlobalSettings((ev) => {
	enabledUsageProviders = readEnabledProviders(ev.settings);
	renderDeck();
});

void streamDeck.connect().then(async () => {
	enabledUsageProviders = readEnabledProviders(await streamDeck.settings.getGlobalSettings());
	renderDeck();
});
