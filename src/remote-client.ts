import { createHash, createPrivateKey, generateKeyPairSync, randomUUID, sign, type JsonWebKey } from "node:crypto";

import { isActiveThread, parseTime, readEffort, toStatus, type ThreadSnapshot } from "./t3-state";
import { toProvider } from "./providers";

export interface RemoteEnvironment {
	environmentId: string;
	label: string;
	origin: string;
	privateKey: JsonWebKey;
	accessToken: string;
	renewAt: number;
	expiresAt: number;
}

export interface PairingTarget {
	origin: string;
	token: string;
}

interface RemoteThread {
	id: string;
	projectId: string;
	title: string;
	providerInstanceId: string | null;
	modelSelection: { model?: string; options?: unknown } | null;
	lineage: { parentThreadId: string | null };
	latestRunId: string | null;
	latestRunRequestedAt?: string | null;
	latestRunStartedAt?: string | null;
	latestRunCompletedAt?: string | null;
	status: string;
	pendingRuntimeRequest: object | null;
	settledOverride: string | null;
	snoozedUntil?: string | null;
	createdAt: string;
	archivedAt: string | null;
	deletedAt: string | null;
}

interface RemoteShell {
	projects: { id: string; title: string }[];
	threads: RemoteThread[];
}

interface TokenResponse {
	access_token: string;
	token_type: string;
	expires_in: number;
}

type AccessToken = Pick<RemoteEnvironment, "accessToken" | "renewAt" | "expiresAt">;

/** An error whose message is short and safe to show in the settings panel. */
export class RemoteError extends Error {
	constructor(
		message: string,
		readonly isUnauthorized = false,
	) {
		super(message);
	}
}

const requestTimeoutMs = 10_000;
const readScope = "orchestration:read";
const accessTokenType = "urn:ietf:params:oauth:token-type:access_token";
const pairingTokenType = "urn:t3:params:oauth:token-type:environment-bootstrap";
const shellPath = "/api/orchestration/shell?omitIdleSubagents=1&omitOlderSettled=1";

function parseUrl(value: string): URL | null {
	try {
		return new URL(value);
	} catch {
		return null;
	}
}

/** Reads a T3 Code pairing link: direct (`https://host/pair#token=`), hosted (`?host=`) or app (`t3code://pair?pairingUrl=`). */
export function parsePairingLink(link: string): PairingTarget {
	const url = parseUrl(link.trim());
	if (url === null) throw new RemoteError("That is not a pairing link");
	if (/^t3code(-[a-z]+)?:$/.test(url.protocol)) {
		const inner = url.host === "pair" ? url.searchParams.get("pairingUrl") : null;
		if (inner === null || !/^https?:/i.test(inner.trim())) throw new RemoteError("That is not a pairing link");
		return parsePairingLink(inner);
	}
	const token = new URLSearchParams(url.hash.slice(1)).get("token") ?? url.searchParams.get("token");
	if (!token) throw new RemoteError("The link has no pairing token");
	const host = url.searchParams.get("host")?.trim();
	const server = host ? parseUrl(/^[a-z][a-z\d+-]*:\/\//i.test(host) ? host : `https://${host}`) : url;
	if (server === null || !/^https?:$/.test(server.protocol)) throw new RemoteError("That is not a pairing link");
	return { origin: server.origin, token };
}

function encodePart(value: object): string {
	return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** Signs a DPoP proof (RFC 9449), so a copied token is useless without the key. */
function createProof(privateKey: JsonWebKey, method: string, url: URL, accessToken?: string): string {
	const { kty, crv, x, y } = privateKey;
	const header = encodePart({ typ: "dpop+jwt", alg: "ES256", jwk: { kty, crv, x, y } });
	const payload = encodePart({
		htm: method,
		htu: `${url.origin}${url.pathname}`,
		jti: randomUUID(),
		iat: Math.floor(Date.now() / 1000),
		...(accessToken === undefined ? {} : { ath: createHash("sha256").update(accessToken).digest("base64url") }),
	});
	const signature = sign("sha256", Buffer.from(`${header}.${payload}`), {
		key: createPrivateKey({ key: privateKey, format: "jwk" }),
		dsaEncoding: "ieee-p1363",
	});
	return `${header}.${payload}.${signature.toString("base64url")}`;
}

async function requestJson<T>(url: URL, init: RequestInit = {}): Promise<T> {
	let response: Response;
	try {
		response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(requestTimeoutMs) });
	} catch {
		throw new RemoteError("Offline");
	}
	if (response.status === 401 || response.status === 403) throw new RemoteError("Access expired or revoked", true);
	if (response.status >= 502 && response.status <= 504) throw new RemoteError("Offline");
	if (!response.ok) throw new RemoteError(`Error ${response.status}`);
	try {
		return (await response.json()) as T;
	} catch {
		throw new RemoteError("Not a T3 Code server");
	}
}

async function requestToken(origin: string, privateKey: JsonWebKey, fields: Record<string, string>): Promise<AccessToken> {
	const url = new URL("/oauth/token", origin);
	const response = await requestJson<TokenResponse>(url, {
		method: "POST",
		headers: { DPoP: createProof(privateKey, "POST", url) },
		body: new URLSearchParams({
			grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
			requested_token_type: accessTokenType,
			...fields,
		}),
	});
	if (typeof response.access_token !== "string" || typeof response.expires_in !== "number") throw new RemoteError("T3 Code version not supported");
	const lifetimeMs = response.expires_in * 1000;
	return { accessToken: response.access_token, renewAt: Date.now() + lifetimeMs / 2, expiresAt: Date.now() + lifetimeMs };
}

export async function pairRemote(target: PairingTarget): Promise<RemoteEnvironment> {
	const descriptor = await requestJson<{ environmentId?: unknown; label?: unknown }>(new URL("/.well-known/t3/environment", target.origin));
	if (typeof descriptor.environmentId !== "string") throw new RemoteError("Not a T3 Code server");
	const privateKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
	const token = await requestToken(target.origin, privateKey, {
		subject_token: target.token,
		subject_token_type: pairingTokenType,
		scope: readScope,
		client_label: "Stream Deck",
		client_device_type: "desktop",
	}).catch((error: unknown) => {
		throw error instanceof RemoteError && error.isUnauthorized ? new RemoteError("The pairing link expired or was already used") : error;
	});
	return {
		environmentId: descriptor.environmentId,
		label: typeof descriptor.label === "string" ? descriptor.label : new URL(target.origin).hostname,
		origin: target.origin,
		privateKey,
		...token,
	};
}

export async function renewAccess(remote: RemoteEnvironment): Promise<RemoteEnvironment> {
	const token = await requestToken(remote.origin, remote.privateKey, { subject_token: remote.accessToken, subject_token_type: accessTokenType });
	return { ...remote, ...token };
}

function toRunStatus(thread: RemoteThread): string | null {
	if (thread.latestRunId === null) return null;
	return thread.status === "idle" ? "completed" : thread.status;
}

function toThreadSnapshot(thread: RemoteThread, projectTitle: string, remote: RemoteEnvironment): ThreadSnapshot {
	const model = thread.modelSelection?.model ?? null;
	return {
		id: thread.id,
		environmentId: remote.environmentId,
		remoteLabel: remote.label,
		isOnline: true,
		title: thread.title,
		projectTitle,
		status: toStatus(toRunStatus(thread), thread.pendingRuntimeRequest !== null),
		provider: toProvider(thread.providerInstanceId, model),
		model,
		effort: readEffort(thread.modelSelection?.options),
		createdAt: Date.parse(thread.createdAt),
		startedAt: parseTime(thread.latestRunStartedAt ?? thread.latestRunRequestedAt ?? null),
		completedAt: parseTime(thread.latestRunCompletedAt ?? null),
	};
}

export async function fetchRemoteThreads(remote: RemoteEnvironment): Promise<ThreadSnapshot[]> {
	const url = new URL(shellPath, remote.origin);
	const shell = await requestJson<RemoteShell>(url, {
		headers: {
			Authorization: `DPoP ${remote.accessToken}`,
			DPoP: createProof(remote.privateKey, "GET", url, remote.accessToken),
			"x-t3-orchestration-protocol": "2",
		},
	});
	if (!Array.isArray(shell.threads) || !Array.isArray(shell.projects)) throw new RemoteError("T3 Code version not supported");
	const projectTitles = new Map(shell.projects.map((project) => [project.id, project.title]));
	const now = Date.now();
	return shell.threads
		.filter((thread) => thread.archivedAt === null && thread.deletedAt === null && thread.lineage.parentThreadId === null)
		.filter((thread) => isActiveThread(toRunStatus(thread), thread.settledOverride, thread.snoozedUntil ?? null, now))
		.map((thread) => toThreadSnapshot(thread, projectTitles.get(thread.projectId) ?? "", remote));
}
