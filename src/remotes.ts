import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { fetchRemoteThreads, pairRemote, parsePairingLink, RemoteError, renewAccess, type RemoteEnvironment } from "./remote-client";
import { readLocalEnvironmentId, type ThreadSnapshot } from "./t3-state";

export interface RemoteStatus {
	environmentId: string;
	label: string;
	host: string;
	status: string;
	isOnline: boolean;
}

interface RemoteState {
	threads: ThreadSnapshot[];
	error: string | null;
	isLoaded: boolean;
	isLoading: boolean;
	nextLoadAt: number;
	nextRenewalAt: number;
}

const refreshIntervalMs = 3000;
const retryIntervalMs = 15_000;
const renewalRetryMs = 300_000;

/** Paired environments with their tokens. A private file, because Stream Deck settings end up in profile exports and backups. */
const defaultStorePath = join(homedir(), "Library", "Application Support", "io.github.nalhin.t3code-streamdeck", "remotes.json");

function messageOf(error: unknown): string {
	return error instanceof RemoteError ? error.message : "Unexpected answer";
}

function emptyState(): RemoteState {
	return { threads: [], error: null, isLoaded: false, isLoading: false, nextLoadAt: 0, nextRenewalAt: 0 };
}

export class Remotes {
	#environments: RemoteEnvironment[];
	#states = new Map<string, RemoteState>();

	constructor(
		private readonly onError: (message: string) => void,
		private readonly storePath = defaultStorePath,
	) {
		this.#environments = this.#read();
	}

	threads(): ThreadSnapshot[] {
		return this.#environments.flatMap(({ environmentId }) => {
			const state = this.#stateOf(environmentId);
			return state.error === null ? state.threads : state.threads.map((thread) => ({ ...thread, isOnline: false }));
		});
	}

	statuses(): RemoteStatus[] {
		return this.#environments.map(({ environmentId, label, origin }) => {
			const state = this.#stateOf(environmentId);
			const isOnline = state.isLoaded && state.error === null;
			return { environmentId, label, host: new URL(origin).host, status: state.error ?? (isOnline ? "Connected" : "Connecting"), isOnline };
		});
	}

	refresh(): void {
		const now = Date.now();
		this.#environments.forEach((environment) => {
			const state = this.#stateOf(environment.environmentId);
			if (state.isLoading || now < state.nextLoadAt) return;
			state.isLoading = true;
			void this.#load(environment, state).finally(() => {
				state.isLoading = false;
				state.nextLoadAt = Date.now() + (state.error === null ? refreshIntervalMs : retryIntervalMs);
			});
		});
	}

	async pair(link: string): Promise<string | null> {
		try {
			const environment = await pairRemote(parsePairingLink(link));
			if (environment.environmentId === readLocalEnvironmentId()) return "That is this Mac. Its threads are already shown";
			this.#save([...this.#environments.filter((candidate) => candidate.environmentId !== environment.environmentId), environment]);
			this.#states.delete(environment.environmentId);
			this.refresh();
			return null;
		} catch (error) {
			this.onError(`Could not pair a remote environment: ${error instanceof Error ? error.message : String(error)}`);
			return messageOf(error);
		}
	}

	remove(environmentId: string): void {
		this.#save(this.#environments.filter((candidate) => candidate.environmentId !== environmentId));
		this.#states.delete(environmentId);
	}

	#stateOf(environmentId: string): RemoteState {
		const state = this.#states.get(environmentId) ?? emptyState();
		this.#states.set(environmentId, state);
		return state;
	}

	async #load(environment: RemoteEnvironment, state: RemoteState): Promise<void> {
		try {
			state.threads = await fetchRemoteThreads(await this.#withFreshAccess(environment, state));
			state.error = null;
			state.isLoaded = true;
		} catch (error) {
			state.error = messageOf(error);
			this.onError(`Could not read ${environment.label}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	async #withFreshAccess(environment: RemoteEnvironment, state: RemoteState): Promise<RemoteEnvironment> {
		const now = Date.now();
		const isExpired = now >= environment.expiresAt;
		if (!isExpired && (now < environment.renewAt || now < state.nextRenewalAt)) return environment;
		try {
			const renewed = await renewAccess(environment);
			const isStillPaired = this.#environments.includes(environment);
			if (isStillPaired) this.#save(this.#environments.map((candidate) => (candidate === environment ? renewed : candidate)));
			return renewed;
		} catch (error) {
			// The current token may still have half its life left, so keep using it and retry later.
			if (isExpired) throw error;
			state.nextRenewalAt = now + renewalRetryMs;
			return environment;
		}
	}

	#read(): RemoteEnvironment[] {
		try {
			return JSON.parse(readFileSync(this.storePath, "utf8")) as RemoteEnvironment[];
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.onError("Could not read the paired environments");
			return [];
		}
	}

	#save(environments: RemoteEnvironment[]): void {
		this.#environments = environments;
		const temporaryPath = `${this.storePath}.tmp`;
		mkdirSync(dirname(this.storePath), { recursive: true, mode: 0o700 });
		writeFileSync(temporaryPath, JSON.stringify(environments), { mode: 0o600 });
		renameSync(temporaryPath, this.storePath);
	}
}
