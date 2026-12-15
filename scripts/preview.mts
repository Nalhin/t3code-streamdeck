import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { fetchClaudeUsage } from "../src/claude-usage";
import { fetchCodexUsage } from "../src/codex-usage";
import { renderInboxDial, renderSummaryDial, renderThreadKey, renderUsageDial } from "../src/render";
import { attentionQueue, readSnapshot } from "../src/t3-state";
import type { UsageResult, UsageState } from "../src/usage";

const outputDir = join(import.meta.dirname, "..", "preview");
const keyCount = Number(process.argv[2] ?? 8);
const snapshot = readSnapshot();
const now = Date.now();

function toState(result: UsageResult): UsageState {
	return result.isOk ? { kind: "ready", limits: result.limits, isStale: false } : { kind: "error", message: result.message };
}

const [claudeUsage, codexUsage] = await Promise.all([fetchClaudeUsage(), fetchCodexUsage()]);
const queue = attentionQueue(snapshot.threads);
const runningCount = snapshot.threads.filter((thread) => thread.status === "running").length;

const keys = Array.from({ length: keyCount }, (_, slot) => renderThreadKey(snapshot.threads[slot], snapshot.isServerRunning, 0, now));
const dials = [
	renderInboxDial(queue[0], 0, queue.length, runningCount, snapshot.isServerRunning, 0, now),
	renderSummaryDial(snapshot, 1),
	renderUsageDial("codex", toState(codexUsage), now),
	renderUsageDial("claude", toState(claudeUsage), now),
];

mkdirSync(outputDir, { recursive: true });
keys.forEach((svg, index) => writeFileSync(join(outputDir, `key-${index}.svg`), svg));
dials.forEach((svg, index) => writeFileSync(join(outputDir, `dial-${index}.svg`), svg));
writeFileSync(
	join(outputDir, "index.html"),
	`<!doctype html><html><head><meta charset="utf-8"><title>T3 Stream Deck preview</title><style>body{background:#1c1c1e;margin:0;padding:24px}.deck{display:grid;grid-template-columns:repeat(4,144px);gap:18px 56px;padding:28px 44px;background:#000;border-radius:24px;width:max-content}.key{width:144px;height:144px;border-radius:16px;overflow:hidden}.strip{grid-column:1/-1;display:flex;border-radius:8px;overflow:hidden;width:800px;margin-left:-28px;margin-top:10px}</style></head><body><div class="deck">${keys.map((svg) => `<div class="key">${svg}</div>`).join("")}<div class="strip">${dials.join("")}</div></div></body></html>`,
);

console.table(
	snapshot.threads.slice(0, keyCount).map((thread) => ({
		title: thread.title.slice(0, 40),
		project: thread.projectTitle,
		status: thread.status,
		provider: thread.provider,
		model: thread.model,
	})),
);
console.log(`server running: ${snapshot.isServerRunning}, threads: ${snapshot.threads.length}, preview: ${join(outputDir, "index.html")}`);
