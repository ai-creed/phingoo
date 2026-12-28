import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { loadCorpus } from "../../../../scripts/attention-eval/lib/corpus";
import {
	corpusRoot,
	exit,
	machineLoad,
	STARTED_AT_MS,
	storeSession,
} from "./make-session";

describe("loadCorpus", () => {
	it("loads a corpus from the given folder", () => {
		const root = corpusRoot();
		storeSession(root, {
			cols: 100,
			rows: 30,
			durationSec: 5,
			cast: [
				[0.5, "o", "hello"],
				[1, "i", "x"],
				[6.25, "r", "90x20"],
			],
			events: [exit(6_000, 0)],
		});
		storeSession(root, { cli: "gemini", id: "other-cli" });

		const { sessions, skipped } = loadCorpus(root, {});

		expect(sessions).toEqual([
			{
				id: "session-1",
				provider: "claude",
				cliVersion: "2.1.352",
				split: "corpus",
				purpose: "development",
				startedAtMs: STARTED_AT_MS,
				endMs: 6_250,
				cast: [
					[0.5, "o", "hello"],
					[1, "i", "x"],
					[6.25, "r", "90x20"],
				],
				events: [exit(6_000, 0)],
				cols: 100,
				rows: 30,
			},
		]);
		expect(skipped).toEqual([{ id: "other-cli", reason: "unsupported CLI" }]);
	});

	it("filters by split and provider", () => {
		const root = corpusRoot();
		storeSession(root, { id: "a" });
		storeSession(root, { id: "b", cli: "codex", version: "0.172.0" });
		storeSession(root, { id: "c", split: "heldout" });
		storeSession(root, { id: "d", cli: "gemini" });
		const ids = (f: Parameters<typeof loadCorpus>[1]) =>
			loadCorpus(root, f).sessions.map((s) => s.id);

		expect(ids({})).toEqual(["a", "b", "c"]);
		expect(ids({ split: "corpus" })).toEqual(["a", "b"]);
		expect(ids({ provider: "codex" })).toEqual(["b"]);
		expect(loadCorpus(root, { provider: "claude" }).skipped).toEqual([]);
	});

	it("old held-out recordings are labelled regression data", () => {
		const root = corpusRoot();
		storeSession(root, { split: "heldout" });
		expect(loadCorpus(root, { split: "heldout" }).sessions[0]).toMatchObject({
			split: "heldout",
			purpose: "regression",
		});
	});

	it("skips a session recorded under more than twice the CPU count, with a reason", () => {
		const root = corpusRoot();
		storeSession(root, { id: "at-limit", events: [machineLoad(8, 8, 4)] });
		storeSession(root, { id: "start", events: [machineLoad(8.1, 1, 4)] });
		storeSession(root, { id: "end", events: [machineLoad(1, 8.1, 4)] });
		storeSession(root, {
			id: "this-host",
			events: [machineLoad(1, 2 * cpus().length + 1)],
		});

		const { sessions, skipped } = loadCorpus(root, {});

		expect(sessions.map((s) => s.id)).toEqual(["at-limit"]);
		expect(skipped).toEqual(
			["end", "start", "this-host"].map((id) => ({
				id,
				reason: "host load above twice the CPU count",
			})),
		);
	});

	it("names why a damaged or unsupported session was skipped", () => {
		const root = corpusRoot();
		const at = (id: string, file: string) =>
			join(storeSession(root, { id }), file);
		rmSync(at("a-no-events", "events.jsonl"));
		writeFileSync(at("b-meta", "meta.json"), "{");
		writeFileSync(at("c-meta-fields", "meta.json"), "{}");
		appendFileSync(at("d-torn-cast", "session.cast"), '[1,"o","tor');
		writeFileSync(at("e-cast-version", "session.cast"), '{"version":3}\n');
		appendFileSync(at("f-cast-code", "session.cast"), '[1,"m","x"]\n');
		appendFileSync(at("g-events", "events.jsonl"), "{}\n");
		writeFileSync(at("h-driver", "DRIVER_ERROR.txt"), "lost");
		appendFileSync(at("i-resize", "session.cast"), '[1,"r","wide"]\n');

		const { sessions, skipped } = loadCorpus(root, {});

		expect(sessions).toEqual([]);
		expect(skipped).toEqual([
			{ id: "a-no-events", reason: "missing events.jsonl" },
			{ id: "b-meta", reason: "damaged meta.json" },
			{ id: "c-meta-fields", reason: "damaged meta.json" },
			{ id: "d-torn-cast", reason: "damaged session.cast" },
			{ id: "e-cast-version", reason: "unsupported cast version" },
			{ id: "f-cast-code", reason: "unsupported cast event" },
			{ id: "g-events", reason: "damaged events.jsonl" },
			{ id: "h-driver", reason: "driver error (labels untrusted)" },
			{ id: "i-resize", reason: "damaged session.cast" },
		]);
	});

	it("fails on a folder that holds no recordings at all", () => {
		expect(() => loadCorpus(corpusRoot(), {})).toThrow(/no recordings/);
	});
});
