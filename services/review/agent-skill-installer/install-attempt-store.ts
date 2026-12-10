import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
	ProviderIdSchema,
	type ProviderId,
} from "../../../shared/contracts/agent-install.js";
import { keepKnownProviders } from "./known-provider-keys.js";

export const CORRUPT_JOURNAL_ERROR = "Install record was unreadable";

const AttemptEntrySchema = z.object({
	startedAt: z.string(),
	error: z.string().nullable(),
});

// z.partialRecord: payloads may contain only a subset of provider keys.
const PersistedSchema = z.partialRecord(ProviderIdSchema, AttemptEntrySchema);

export type AttemptEntry = { startedAt: string; error: string | null };
type Entries = Partial<Record<ProviderId, AttemptEntry>>;

export type JournalSnapshot =
	| { kind: "ok"; entries: Entries }
	| { kind: "corrupt" };

/**
 * Durable record of unfinished installs. A corrupt file is only ever replaced
 * by a materialised file marking every provider incomplete; `load` never writes.
 */
export class InstallAttemptStore {
	constructor(
		private readonly filePath: string,
		private readonly now: () => Date = () => new Date(),
	) {}

	#queue: Promise<void> = Promise.resolve();

	async load(): Promise<JournalSnapshot> {
		let raw: string;
		try {
			raw = await readFile(this.filePath, "utf-8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				return { kind: "ok", entries: {} };
			}
			return { kind: "corrupt" };
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			return { kind: "corrupt" };
		}
		const result = PersistedSchema.safeParse(keepKnownProviders(parsed));
		if (!result.success) return { kind: "corrupt" };
		return { kind: "ok", entries: result.data };
	}

	begin(id: ProviderId): Promise<void> {
		return this.#mutate((entries) => {
			entries[id] = { startedAt: this.now().toISOString(), error: null };
		});
	}

	fail(id: ProviderId, error: string): Promise<void> {
		return this.#mutate((entries) => {
			entries[id] = {
				startedAt: entries[id]?.startedAt ?? this.now().toISOString(),
				error,
			};
		});
	}

	clear(id: ProviderId): Promise<void> {
		return this.#mutate((entries) => {
			delete entries[id];
		});
	}

	#mutate(change: (entries: Entries) => void): Promise<void> {
		this.#queue = this.#queue
			.catch(() => {})
			.then(async () => {
				const entries = await this.#loadForWrite();
				change(entries);
				await this.#write(entries);
			});
		return this.#queue;
	}

	async #loadForWrite(): Promise<Entries> {
		const snapshot = await this.load();
		if (snapshot.kind === "ok") return { ...snapshot.entries };
		const stamp = this.now().toISOString();
		await copyFile(
			this.filePath,
			`${this.filePath}.corrupt-${stamp.replaceAll(":", "-")}`,
		).catch(() => {});
		const incomplete: Entries = {};
		for (const id of ProviderIdSchema.options) {
			incomplete[id] = { startedAt: stamp, error: CORRUPT_JOURNAL_ERROR };
		}
		await this.#write(incomplete);
		return incomplete;
	}

	async #write(entries: Entries): Promise<void> {
		await mkdir(dirname(this.filePath), { recursive: true });
		const tmp = join(
			dirname(this.filePath),
			`.install-attempts.tmp-${randomUUID()}`,
		);
		await writeFile(tmp, JSON.stringify(entries, null, 2), "utf-8");
		await rename(tmp, this.filePath);
	}
}
