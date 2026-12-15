import { execFile } from "node:child_process";

import streamDeck, { type Action, type DialAction, type KeyAction } from "@elgato/streamdeck";
import type { JsonObject } from "@elgato/utils";

import {
	ClaudeUsageDial,
	CodexUsageDial,
	DoneDial,
	InboxDial,
	SummaryDial,
	ThreadKey,
	claudeUsageDialUuid,
	codexUsageDialUuid,
	doneDialUuid,
	inboxDialUuid,
	summaryDialUuid,
	threadKeyUuid,
} from "./actions";
import { fetchClaudeUsage } from "./claude-usage";
import { fetchCodexUsage } from "./codex-usage";
import { doneMetrics, renderDoneDial, renderHistoryDial, renderInboxDial, renderUsageOptIn, renderSummaryDial, renderThreadKey, renderUsageDial, toBase64DataUrl, toDataUrl } from "./render";
import { fetchUsageHistory, type HistoryMetric, type UsageHistory } from "./usage-history";
import { attentionQueue, readDoneStats, readSnapshot, type DoneStats, type T3Snapshot, type ThreadSnapshot } from "./t3-state";
import type { Provider } from "./providers";
import type { HistoryState, Loadable, Result, UsageLimit } from "./usage";

type AnyAction = Action<JsonObject>;
type AnyKeyAction = KeyAction<JsonObject>;
type AnyDialAction = DialAction<JsonObject>;

interface InboxSelection {
	index: number;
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
const inboxResetMs = 20_000;
const pageResetMs = 30_000;
const historyPages: HistoryMetric[] = ["spending", "tokens"];
const usagePageCount = historyPages.length + 1;
const doneStatsTtlMs = 30_000;

const threadKey = new ThreadKey();
const summaryDial = new SummaryDial();
const inboxDial = new InboxDial();
const doneDial = new DoneDial();
const shownImages = new Map<string, string>();
const threadLinksByAction = new Map<string, string>();
const inboxByAction = new Map<string, InboxSelection>();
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

function readSnapshotSafely(): T3Snapshot | null {
	try {
		return readSnapshot();
	} catch (error) {
		logError(`Could not read T3 Code state: ${error instanceof Error ? error.message : String(error)}`);
		return null;
	}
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

function rememberThreadLink(actionId: string, snapshot: T3Snapshot | null, thread: ThreadSnapshot | undefined): void {
	if (snapshot !== null && thread !== undefined) threadLinksByAction.set(actionId, threadLink(snapshot.environmentId, thread.id));
	else threadLinksByAction.delete(actionId);
}

function openThread(link: string | undefined): void {
	execFile("open", link === undefined ? ["-b", t3CodeBundleId] : [link]);
}

function openNextThread(): void {
	const snapshot = readSnapshotSafely();
	const thread = snapshot === null ? undefined : attentionQueue(snapshot.threads)[0];
	openThread(snapshot !== null && thread !== undefined ? threadLink(snapshot.environmentId, thread.id) : undefined);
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
			rememberThreadLink(key.id, snapshot, thread);
			showKeyImage(key, renderThreadKey(thread, snapshot?.isServerRunning ?? false, tick, now));
		}),
	);
}

function renderInboxDials(dials: AnyDialAction[], snapshot: T3Snapshot | null, now: number): void {
	const queue = attentionQueue(snapshot?.threads ?? []);
	const runningCount = snapshot?.threads.filter((thread) => thread.status === "running").length ?? 0;
	dials.forEach((dial) => {
		const previous = inboxByAction.get(dial.id);
		const index = previous !== undefined && now - previous.movedAt <= inboxResetMs ? Math.min(previous.index, Math.max(0, queue.length - 1)) : 0;
		inboxByAction.set(dial.id, { index, size: queue.length, movedAt: previous?.movedAt ?? 0 });
		const thread = queue[index];
		rememberThreadLink(dial.id, snapshot, thread);
		showDialImage(dial, renderInboxDial(thread, index, queue.length, runningCount, snapshot?.isServerRunning ?? false, tick, now));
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
	const inboxDials = visibleDials(inboxDial.actions);
	const now = Date.now();
	if (threadKeys.length + summaryDials.length + inboxDials.length > 0) {
		const snapshot = readSnapshotSafely();
		renderThreadKeys(threadKeys, snapshot, now);
		renderInboxDials(inboxDials, snapshot, now);
		summaryDials.forEach((dial) => showDialImage(dial, renderSummaryDial(snapshot, tick)));
	}
	usageDials.forEach((usageDial) => renderUsageDials(usageDial, now));
	renderDoneDials(now);
}

function stepInbox(actionId: string, ticks: number): void {
	const current = inboxByAction.get(actionId) ?? { index: 0, size: 0, movedAt: 0 };
	const index = Math.min(Math.max(0, current.size - 1), Math.max(0, current.index + ticks));
	inboxByAction.set(actionId, { ...current, index, movedAt: Date.now() });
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
	if (manifestId === threadKeyUuid || manifestId === inboxDialUuid) openThread(threadLinksByAction.get(actionId));
	else if (manifestId === summaryDialUuid) openNextThread();
	else if (manifestId === doneDialUuid) openThread(undefined);
	else if (usageDial !== undefined) refreshUsage(usageDial, actionId);
}

streamDeck.actions.registerAction(threadKey);
streamDeck.actions.registerAction(summaryDial);
streamDeck.actions.registerAction(inboxDial);
streamDeck.actions.registerAction(doneDial);
usageDials.forEach((usageDial) => streamDeck.actions.registerAction(usageDial.action));

streamDeck.actions.onWillAppear((ev) => {
	shownImages.delete(ev.action.id);
	setImmediate(renderDeck);
});

streamDeck.actions.onWillDisappear((ev) => {
	shownImages.delete(ev.action.id);
	threadLinksByAction.delete(ev.action.id);
	inboxByAction.delete(ev.action.id);
	pageByAction.delete(ev.action.id);
	setImmediate(renderDeck);
});

streamDeck.actions.onKeyDown((ev) => pressAction(ev.action.manifestId, ev.action.id));
streamDeck.actions.onDialDown((ev) => pressAction(ev.action.manifestId, ev.action.id));
streamDeck.actions.onTouchTap((ev) => pressAction(ev.action.manifestId, ev.action.id));

streamDeck.actions.onDialRotate((ev) => {
	if (ev.action.manifestId === inboxDialUuid) stepInbox(ev.action.id, ev.payload.ticks);
	else if (ev.action.manifestId === doneDialUuid) turnPage(ev.action.id, ev.payload.ticks, doneMetrics.length);
	else if (usageDials.some((usageDial) => usageDial.uuid === ev.action.manifestId)) turnPage(ev.action.id, ev.payload.ticks, usagePageCount);
});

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
