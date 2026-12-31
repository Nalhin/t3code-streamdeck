import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { renderDoneDial, renderHistoryDial, renderQueueDial, renderSummaryDial, renderThreadKey, renderUsageDial } from "../src/render";
import { attentionQueue, type DoneStats, type T3Snapshot, type ThreadSnapshot } from "../src/t3-state";
import type { Provider } from "../src/providers";
import type { HistoryState, UsageState } from "../src/usage";

interface Page {
	name: string;
	width: number;
	height: number;
	body: string;
}

const rootDir = join(import.meta.dirname, "..");
const htmlDir = join(rootDir, "preview", "screenshots");
const imageDir = join(rootDir, "docs", "images");
const chromePath = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const now = Date.now();
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const base = { environmentId: "sample", remoteLabel: null, isOnline: true, createdAt: 0, startedAt: null, completedAt: null, effort: null };
const threads: ThreadSnapshot[] = [
	{ ...base, id: "1", title: "Add dark mode toggle", projectTitle: "web-app", status: "running", provider: "claude", model: "claude-opus-5-5", startedAt: now - 12 * minute - 5000 },
	{ ...base, id: "2", title: "Migrate auth to passkeys", projectTitle: "api", status: "needs-input", provider: "claude", model: "claude-opus-5-5" },
	{ ...base, id: "3", title: "Fix flaky checkout test", projectTitle: "web-app", status: "running", provider: "codex", model: "gpt-6-luna", startedAt: now - 65 * minute },
	{ ...base, id: "4", title: "Write release notes", projectTitle: "docs", status: "completed", provider: "claude", model: "claude-opus-5-5", completedAt: now - 25 * minute },
	{ ...base, id: "5", title: "Bump dependencies", projectTitle: "web-app", status: "failed", provider: "codex", model: "gpt-6-luna", completedAt: now - 2 * hour },
	{ ...base, id: "6", title: "Speed up search index", projectTitle: "api", status: "completed", provider: "claude", model: "claude-opus-5-5", completedAt: now - 3 * hour },
	{ ...base, id: "7", title: "Refactor billing service", projectTitle: "api", status: "interrupted", provider: "claude", model: "claude-opus-5-5", completedAt: now - 10 * minute },
	{ ...base, id: "8", title: "Plan onboarding emails", projectTitle: "web-app", status: "new", provider: "codex", model: "gpt-6-luna" },
];
const snapshot: T3Snapshot = { isOnline: true, threads };

const limits: Record<Provider, UsageState> = {
	claude: {
		kind: "ready",
		isStale: false,
		limits: [
			{ label: "5h", percent: 38, severity: "normal", resetsAt: now + 2 * hour + 14 * minute, windowMs: 5 * hour },
			{ label: "Week", percent: 61, severity: "normal", resetsAt: now + 3 * day + 4 * hour, windowMs: 7 * day },
		],
	},
	codex: {
		kind: "ready",
		isStale: false,
		limits: [
			{ label: "5h", percent: 12, severity: "normal", resetsAt: now + 3 * hour + 40 * minute, windowMs: 5 * hour },
			{ label: "Week", percent: 27, severity: "normal", resetsAt: now + 5 * day + 2 * hour, windowMs: 7 * day },
		],
	},
};

const history: Record<"spending" | "tokens", Record<Provider, number[]>> = {
	spending: {
		claude: [42, 58, 0, 12, 96, 131, 88, 104, 120, 35, 8, 76, 142, 64],
		codex: [3, 0, 6, 9, 4, 0, 2, 7, 12, 5, 8, 3, 0, 6],
	},
	tokens: {
		claude: [31e6, 44e6, 0, 9e6, 71e6, 96e6, 64e6, 78e6, 88e6, 26e6, 6e6, 55e6, 104e6, 47e6],
		codex: [4e6, 0, 8e6, 11e6, 5e6, 0, 3e6, 9e6, 15e6, 6e6, 10e6, 4e6, 0, 8e6],
	},
};

const doneStats: DoneStats = {
	tasks: [2, 4, 0, 1, 6, 8, 5, 7, 9, 3, 0, 4, 7, 3],
	merged: [1, 3, 0, 0, 4, 6, 3, 5, 7, 2, 0, 3, 5, 2],
	turns: [14, 31, 0, 6, 48, 72, 39, 55, 80, 22, 3, 36, 61, 27],
};

function historyState(metric: "spending" | "tokens", provider: Provider): HistoryState {
	return { kind: "ready", isStale: false, days: history[metric][provider].map((value, index) => ({ day: now - (13 - index) * day, value })) };
}

const queue = attentionQueue(threads);
const queueDial = (position: number) => renderQueueDial(queue[position], position, queue.length, 0, now);
const summary = renderSummaryDial(snapshot, 1);
const done = renderDoneDial(doneStats, 0);
const usage = (provider: Provider) => renderUsageDial(provider, limits[provider], now, 0, 3);

const font = "-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif";
const keyGap = 28;
const deviceWidth = 800 + 2 * 36;

const deckPage: Page = {
	name: "deck",
	width: deviceWidth + 48,
	height: 36 + 2 * 144 + 24 + 34 + 100 + 30 + 64 + 36 + 48,
	body: `<div style="margin:24px;width:${deviceWidth}px;box-sizing:border-box;padding:36px;background:#050505;border-radius:36px;box-shadow:inset 0 0 0 2px #1f1f22">
<div style="display:grid;grid-template-columns:repeat(4,144px);gap:24px ${keyGap}px;justify-content:center">${threads.map((thread) => `<div style="width:144px;height:144px;border-radius:18px;overflow:hidden">${renderThreadKey(thread, 0, now)}</div>`).join("")}</div>
<div style="display:flex;margin-top:34px;border-radius:10px;overflow:hidden;width:800px">${[summary, done, usage("codex"), usage("claude")].join("")}</div>
<div style="display:flex;justify-content:space-around;margin-top:30px">${Array.from({ length: 4 }, () => `<div style="width:64px;height:64px;border-radius:50%;background:radial-gradient(circle at 40% 35%,#3f3f46,#18181b 70%);box-shadow:0 0 0 2px #27272a"></div>`).join("")}</div>
</div>`,
};

const keyStates: [string, ThreadSnapshot][] = [
	["Running, Claude", threads[0]],
	["Running, Codex", threads[2]],
	["Needs you", threads[1]],
	["Done", threads[3]],
	["Failed", threads[4]],
	["Stopped", threads[6]],
	["Not started", threads[7]],
];

const keysPage: Page = {
	name: "thread-keys",
	width: keyStates.length * 144 + (keyStates.length - 1) * 20 + 56,
	height: 28 + 144 + 32 + 28,
	body: `<div style="box-sizing:border-box;height:100%;padding:28px;background:#111113;border-radius:24px;display:flex;gap:20px">${keyStates
		.map(
			([label, thread]) =>
				`<figure style="margin:0"><div style="width:144px;height:144px;border-radius:18px;overflow:hidden">${renderThreadKey(thread, 0, now)}</div><figcaption style="margin-top:10px;font:13px ${font};color:#a1a1aa">${label}</figcaption></figure>`,
		)
		.join("")}</div>`,
};

const dialRows: [string, [string, string][]][] = [
	["Summary", [["At rest", summary], ["Turn: what needs you", queueDial(0)], ["Turn again: next to review", queueDial(1)]]],
	["Done", [["Threads settled", done], ["Turn: PRs merged", renderDoneDial(doneStats, 1)], ["Turn again: agent turns", renderDoneDial(doneStats, 2)]]],
	["Claude usage", [["Limits", usage("claude")], ["Turn: spending", renderHistoryDial("claude", "spending", historyState("spending", "claude"), 1, 3)], ["Turn again: tokens", renderHistoryDial("claude", "tokens", historyState("tokens", "claude"), 2, 3)]]],
	["Codex usage", [["Limits", usage("codex")], ["Turn: spending", renderHistoryDial("codex", "spending", historyState("spending", "codex"), 1, 3)], ["Turn again: tokens", renderHistoryDial("codex", "tokens", historyState("tokens", "codex"), 2, 3)]]],
];

const dialsPage: Page = {
	name: "dials",
	width: 150 + 3 * 200 + 2 * 20 + 56,
	height: 28 + dialRows.length * (100 + 25) + (dialRows.length - 1) * 22 + 28,
	body: `<div style="box-sizing:border-box;height:100%;padding:28px;background:#111113;border-radius:24px;display:grid;grid-template-columns:150px repeat(3,200px);gap:22px 20px;align-items:start">${dialRows
		.map(
			([title, dials]) =>
				`<div style="font:600 15px ${font};color:#f4f4f5;padding-top:40px">${title}</div>${[0, 1, 2]
					.map((index) => {
						const dial = dials[index];
						return dial === undefined
							? "<div></div>"
							: `<figure style="margin:0"><div style="width:200px;height:100px;border-radius:10px;overflow:hidden">${dial[1]}</div><figcaption style="margin-top:10px;font:13px ${font};color:#a1a1aa">${dial[0]}</figcaption></figure>`;
					})
					.join("")}`,
		)
		.join("")}</div>`,
};

mkdirSync(htmlDir, { recursive: true });
mkdirSync(imageDir, { recursive: true });

[deckPage, keysPage, dialsPage].forEach((page) => {
	const htmlPath = join(htmlDir, `${page.name}.html`);
	writeFileSync(
		htmlPath,
		`<!doctype html><html style="width:${page.width}px;height:${page.height}px"><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:transparent;overflow:hidden}</style></head><body>${page.body}</body></html>`,
	);
	if (!existsSync(chromePath)) return console.log(`Wrote ${htmlPath}. Set CHROME_PATH to capture it.`);
	execFileSync(chromePath, [
		"--headless=new",
		"--disable-gpu",
		"--hide-scrollbars",
		"--force-device-scale-factor=2",
		"--default-background-color=00000000",
		`--window-size=${page.width},${page.height}`,
		`--screenshot=${join(imageDir, `${page.name}.png`)}`,
		pathToFileURL(htmlPath).href,
	], { stdio: "ignore" });
	console.log(`Captured docs/images/${page.name}.png`);
});
