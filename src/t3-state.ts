import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { dayIndexOf, dayStarts, trendDayCount } from "./days";
import { toProvider, type Provider } from "./providers";

export type ThreadStatus = "needs-input" | "running" | "completed" | "failed" | "interrupted" | "new";

export interface ThreadSnapshot {
	id: string;
	environmentId: string;
	/** Name of the machine the thread runs on; null for this Mac. */
	remoteLabel: string | null;
	isOnline: boolean;
	title: string;
	projectTitle: string;
	status: ThreadStatus;
	provider: Provider | null;
	model: string | null;
	effort: string | null;
	createdAt: number;
	startedAt: number | null;
	completedAt: number | null;
}

export type DoneMetric = "tasks" | "merged" | "turns";

export type DoneStats = Record<DoneMetric, number[]>;

export interface T3Snapshot {
	isOnline: boolean;
	threads: ThreadSnapshot[];
}

interface ThreadRow {
	thread_id: string;
	title: string;
	project_title: string | null;
	run_status: string | null;
	run_started_at: string | null;
	run_completed_at: string | null;
	instance_id: string | null;
	model: string | null;
	model_options: string | null;
	settled_override: string | null;
	snoozed_until: string | null;
	pending_requests: number;
	created_at: string;
}

export const t3UserDataDir = join(process.env.T3CODE_HOME ?? join(homedir(), ".t3"), "userdata");
const databasePath = join(t3UserDataDir, "statev2.sqlite");
const serverRuntimePath = join(t3UserDataDir, "server-runtime.json");
const environmentIdPath = join(t3UserDataDir, "environment-id");
const activeRunStatuses = new Set(["queued", "preparing", "starting", "running", "waiting"]);
const finishedStatuses = new Set<ThreadStatus>(["completed", "failed", "interrupted"]);

const threadsQuery = `
	with latest_runs as (
		select
			thread_id,
			status,
			requested_at,
			completed_at,
			coalesce(json_extract(payload_json, '$.startedAt'), requested_at) as started_at,
			json_extract(payload_json, '$.modelSelection.instanceId') as instance_id,
			json_extract(payload_json, '$.modelSelection.model') as model,
			json_extract(payload_json, '$.modelSelection.options') as model_options,
			row_number() over (partition by thread_id order by ordinal desc) as position
		from orchestration_v2_projection_runs
	),
	pending_requests as (
		select thread_id, count(*) as count
		from orchestration_v2_projection_runtime_requests
		where status = 'pending'
		group by thread_id
	)
	select
		t.thread_id,
		t.title,
		t.created_at,
		p.title as project_title,
		r.status as run_status,
		r.started_at as run_started_at,
		r.completed_at as run_completed_at,
		coalesce(r.instance_id, json_extract(t.payload_json, '$.modelSelection.instanceId')) as instance_id,
		coalesce(r.model, json_extract(t.payload_json, '$.modelSelection.model')) as model,
		coalesce(r.model_options, json_extract(t.payload_json, '$.modelSelection.options')) as model_options,
		json_extract(t.payload_json, '$.settledOverride') as settled_override,
		json_extract(t.payload_json, '$.snoozedUntil') as snoozed_until,
		coalesce(q.count, 0) as pending_requests
	from orchestration_v2_projection_threads t
	left join latest_runs r on r.thread_id = t.thread_id and r.position = 1
	left join pending_requests q on q.thread_id = t.thread_id
	left join projection_projects p on p.project_id = t.project_id
	where t.archived_at is null
		and t.deleted_at is null
		and json_extract(t.payload_json, '$.lineage.parentThreadId') is null
	order by t.created_at asc
`;

const doneQueries: Record<DoneMetric, string> = {
	tasks: `
		select json_extract(payload_json, '$.settledAt') as at
		from orchestration_v2_projection_threads
		where deleted_at is null
			and json_extract(payload_json, '$.settledOverride') = 'settled'
			and json_extract(payload_json, '$.lineage.parentThreadId') is null
			and json_extract(payload_json, '$.settledAt') >= ?
	`,
	merged: `
		select min(json_extract(pr.value, '$.snapshot.mergedAt')) as at
		from orchestration_v2_projection_threads t, json_each(json_extract(t.payload_json, '$.pullRequests')) pr
		where t.deleted_at is null
			and json_extract(pr.value, '$.snapshot.state') = 'merged'
			and json_extract(pr.value, '$.snapshot.mergedAt') >= ?
		group by json_extract(pr.value, '$.url')
	`,
	turns: `
		select completed_at as at
		from orchestration_v2_projection_runs
		where status = 'completed' and completed_at >= ?
	`,
};

export function parseTime(value: string | null): number | null {
	return value === null ? null : Date.parse(value);
}

export function toStatus(runStatus: string | null, hasPendingRequest: boolean): ThreadStatus {
	if (runStatus === null) return "new";
	if (activeRunStatuses.has(runStatus)) return hasPendingRequest ? "needs-input" : "running";
	if (runStatus === "failed") return "failed";
	if (runStatus === "interrupted" || runStatus === "rolled_back") return "interrupted";
	return "completed";
}

export function readEffort(options: unknown): string | null {
	if (!Array.isArray(options)) return null;
	const effort = (options as { id?: string; value?: unknown }[]).find((option) => /effort/i.test(option.id ?? ""));
	return typeof effort?.value === "string" ? effort.value : null;
}

function parseOptions(options: string | null): unknown {
	try {
		return JSON.parse(options ?? "[]");
	} catch {
		return null;
	}
}

function toThreadSnapshot(row: ThreadRow, environmentId: string, isOnline: boolean): ThreadSnapshot {
	return {
		id: row.thread_id,
		environmentId,
		remoteLabel: null,
		isOnline,
		title: row.title,
		projectTitle: row.project_title ?? "",
		status: toStatus(row.run_status, row.pending_requests > 0),
		provider: toProvider(row.instance_id, row.model),
		model: row.model,
		effort: readEffort(parseOptions(row.model_options)),
		createdAt: Date.parse(row.created_at),
		startedAt: parseTime(row.run_started_at),
		completedAt: parseTime(row.run_completed_at),
	};
}

export function isReadyForReview(thread: ThreadSnapshot): boolean {
	return finishedStatuses.has(thread.status);
}

export function attentionQueue(threads: ThreadSnapshot[]): ThreadSnapshot[] {
	const waitingForInput = threads.filter((thread) => thread.isOnline && thread.status === "needs-input");
	const readyForReview = threads.filter(isReadyForReview).sort((left, right) => (left.completedAt ?? 0) - (right.completedAt ?? 0));
	return [...waitingForInput, ...readyForReview];
}

export function isActiveThread(runStatus: string | null, settledOverride: string | null, snoozedUntil: string | null, now: number): boolean {
	if (runStatus !== null && activeRunStatuses.has(runStatus)) return true;
	if (settledOverride === "settled") return false;
	const snoozeEnd = parseTime(snoozedUntil);
	return snoozeEnd === null || snoozeEnd <= now;
}

export function readLocalEnvironmentId(): string | null {
	try {
		return readFileSync(environmentIdPath, "utf8").trim();
	} catch {
		return null;
	}
}

/** Merges this Mac's threads with remote ones, oldest first, so each thread keeps its key. */
export function combineSnapshots(local: T3Snapshot | null, remoteThreads: ThreadSnapshot[], isRemoteOnline: boolean): T3Snapshot | null {
	if (local === null && remoteThreads.length === 0 && !isRemoteOnline) return null;
	return {
		isOnline: isRemoteOnline || (local?.isOnline ?? false),
		threads: [...(local?.threads ?? []), ...remoteThreads].sort((left, right) => left.createdAt - right.createdAt),
	};
}

function isServerRunning(): boolean {
	try {
		const { pid } = JSON.parse(readFileSync(serverRuntimePath, "utf8")) as { pid: number };
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function countByDay(database: DatabaseSync, query: string, starts: number[]): number[] {
	const counts: number[] = Array(trendDayCount).fill(0);
	const rows = database.prepare(query).all(new Date(starts[0]).toISOString()) as unknown as { at: string | null }[];
	rows.forEach((row) => {
		const dayIndex = row.at === null ? null : dayIndexOf(starts, Date.parse(row.at));
		if (dayIndex !== null) counts[dayIndex] += 1;
	});
	return counts;
}

export function readDoneStats(now: number): DoneStats {
	const database = new DatabaseSync(databasePath, { readOnly: true });
	try {
		database.exec("pragma busy_timeout = 500");
		const starts = dayStarts(now);
		return {
			tasks: countByDay(database, doneQueries.tasks, starts),
			merged: countByDay(database, doneQueries.merged, starts),
			turns: countByDay(database, doneQueries.turns, starts),
		};
	} finally {
		database.close();
	}
}

export function readSnapshot(): T3Snapshot {
	const database = new DatabaseSync(databasePath, { readOnly: true });
	try {
		database.exec("pragma busy_timeout = 500");
		const rows = database.prepare(threadsQuery).all() as unknown as ThreadRow[];
		const now = Date.now();
		const environmentId = readFileSync(environmentIdPath, "utf8").trim();
		const isOnline = isServerRunning();
		return {
			isOnline,
			threads: rows
				.filter((row) => isActiveThread(row.run_status, row.settled_override, row.snoozed_until, now))
				.map((row) => toThreadSnapshot(row, environmentId, isOnline)),
		};
	} finally {
		database.close();
	}
}
