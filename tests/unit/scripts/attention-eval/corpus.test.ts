import { appendFileSync, rmSync, writeFileSync } from "node:fs";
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

/** The ID of a session stored under the helper's default CLI and version. */
const claude = (id: string) => `claude/2.1.352/${id}`;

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
				id: claude("session-1"),
				provider: "claude",
				cliVersion: "2.1.352",
				split: "corpus",
				tier: "real-model",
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
		expect(skipped).toEqual([
			{ id: "gemini/2.1.352/other-cli", reason: "unsupported CLI" },
		]);
	});

	it("names each session apart from its namesakes", () => {
		const root = corpusRoot();
		for (const cli of ["claude", "codex", "gemini"]) {
			for (const version of ["1.0.0", "2.0.0"]) {
				storeSession(root, { cli, version, id: "s1" });
				storeSession(root, { cli, version, id: "s2", tier: null });
			}
		}

		const { sessions, skipped } = loadCorpus(root, {});

		expect(sessions.map((s) => s.id)).toEqual([
			"claude/1.0.0/s1",
			"claude/2.0.0/s1",
			"codex/1.0.0/s1",
			"codex/2.0.0/s1",
		]);
		const names = skipped.map((s) => s.id);
		expect(names).toHaveLength(8);
		expect(new Set(names).size).toBe(8);
		expect(names).toContain("claude/2.0.0/s2");
	});

	it("filters by split and provider", () => {
		const root = corpusRoot();
		storeSession(root, { id: "a" });
		storeSession(root, { id: "b", cli: "codex", version: "0.172.0" });
		storeSession(root, { id: "c", split: "heldout" });
		storeSession(root, { id: "d", cli: "gemini" });
		const ids = (f: Parameters<typeof loadCorpus>[1]) =>
			loadCorpus(root, f).sessions.map((s) => s.id);

		const [a, b, c] = [claude("a"), "codex/0.172.0/b", claude("c")];
		expect(ids({})).toEqual([a, b, c]);
		expect(ids({ split: "corpus" })).toEqual([a, b]);
		expect(ids({ provider: "codex" })).toEqual([b]);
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
			id: "uncounted",
			events: [machineLoad(1, 20.1)],
		});
		storeSession(root, {
			id: "uncounted-at-limit",
			events: [machineLoad(20, 20)],
		});

		const { sessions, skipped } = loadCorpus(root, {});

		expect(sessions.map((s) => s.id)).toEqual([
			claude("at-limit"),
			claude("uncounted-at-limit"),
		]);
		expect(skipped).toEqual(
			["end", "start", "uncounted"].map((id) => ({
				id: claude(id),
				reason: "host load above twice the CPU count",
			})),
		);
	});

	it("judges a recording without a CPU count by the count it is given", () => {
		const root = corpusRoot();
		storeSession(root, { events: [machineLoad(9, 9)] });
		const skippedOn = (recordingCpus: number) =>
			loadCorpus(root, { recordingCpus }).skipped.length;

		expect(skippedOn(4)).toBe(1);
		expect(skippedOn(5)).toBe(0);
	});

	it("keeps the tier and skips a session without a known one", () => {
		const root = corpusRoot();
		storeSession(root, { id: "a", tier: "scripted-model" });
		storeSession(root, { id: "b", tier: "no-login" });
		storeSession(root, { id: "c", tier: null });
		storeSession(root, { id: "d", tier: "something-else" });

		const { sessions, skipped } = loadCorpus(root, {});

		expect(sessions.map((s) => s.tier)).toEqual(["scripted-model", "no-login"]);
		expect(skipped).toEqual(
			["c", "d"].map((id) => ({
				id: claude(id),
				reason: "unknown recording tier",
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
			{ id: claude("a-no-events"), reason: "missing events.jsonl" },
			{ id: claude("b-meta"), reason: "damaged meta.json" },
			{ id: claude("c-meta-fields"), reason: "damaged meta.json" },
			{ id: claude("d-torn-cast"), reason: "damaged session.cast" },
			{ id: claude("e-cast-version"), reason: "unsupported cast version" },
			{ id: claude("f-cast-code"), reason: "unsupported cast event" },
			{ id: claude("g-events"), reason: "damaged events.jsonl" },
			{ id: claude("h-driver"), reason: "driver error (labels untrusted)" },
			{ id: claude("i-resize"), reason: "damaged session.cast" },
		]);
	});

	it("fails on a folder that holds no recordings at all", () => {
		expect(() => loadCorpus(corpusRoot(), {})).toThrow(/no recordings/);
	});
});
