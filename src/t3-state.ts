import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { dayIndexOf, dayStarts, trendDayCount } from "./days";
import { toProvider, type Provider } from "./providers";

export type ThreadStatus = "needs-input" | "running" | "completed" | "failed" | "interrupted" | "new";

export interface ThreadSnapshot {
	id: string;
	title: string;
	projectTitle: string;
	status: ThreadStatus;
	provider: Provider | null;
	model: string | null;
	effort: string | null;
	startedAt: number | null;
	completedAt: number | null;
}

export type DoneMetric = "tasks" | "merged" | "turns";

export type DoneStats = Record<DoneMetric, number[]>;

export interface T3Snapshot {
	isServerRunning: boolean;
	environmentId: string;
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

function parseTime(value: string | null): number | null {
	return value === null ? null : Date.parse(value);
}

function toStatus(row: ThreadRow): ThreadStatus {
	if (row.run_status === null) return "new";
	if (activeRunStatuses.has(row.run_status)) return row.pending_requests > 0 ? "needs-input" : "running";
	if (row.run_status === "failed") return "failed";
	if (row.run_status === "interrupted" || row.run_status === "rolled_back") return "interrupted";
	return "completed";
}

function readEffort(options: string | null): string | null {
	try {
		const effort = (JSON.parse(options ?? "[]") as { id?: string; value?: unknown }[]).find((option) => /effort/i.test(option.id ?? ""));
		return typeof effort?.value === "string" ? effort.value : null;
	} catch {
		return null;
	}
}

function toThreadSnapshot(row: ThreadRow): ThreadSnapshot {
	return {
		id: row.thread_id,
		title: row.title,
		projectTitle: row.project_title ?? "",
		status: toStatus(row),
		provider: toProvider(row.instance_id, row.model),
		model: row.model,
		effort: readEffort(row.model_options),
		startedAt: parseTime(row.run_started_at),
		completedAt: parseTime(row.run_completed_at),
	};
}

export function isReadyForReview(thread: ThreadSnapshot): boolean {
	return finishedStatuses.has(thread.status);
}

export function attentionQueue(threads: ThreadSnapshot[]): ThreadSnapshot[] {
	const waitingForInput = threads.filter((thread) => thread.status === "needs-input");
	const readyForReview = threads.filter(isReadyForReview).sort((left, right) => (left.completedAt ?? 0) - (right.completedAt ?? 0));
	return [...waitingForInput, ...readyForReview];
}

function isActiveRow(row: ThreadRow, now: number): boolean {
	if (row.run_status !== null && activeRunStatuses.has(row.run_status)) return true;
	if (row.settled_override === "settled") return false;
	const snoozedUntil = parseTime(row.snoozed_until);
	return snoozedUntil === null || snoozedUntil <= now;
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
		return {
			isServerRunning: isServerRunning(),
			environmentId: readFileSync(environmentIdPath, "utf8").trim(),
			threads: rows.filter((row) => isActiveRow(row, now)).map(toThreadSnapshot),
		};
	} finally {
		database.close();
	}
}
