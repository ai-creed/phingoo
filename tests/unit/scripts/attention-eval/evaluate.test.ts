import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
	evaluateCorpus,
	sourceRevision,
} from "../../../../scripts/attention-eval/lib/evaluate";
import { buildReport } from "../../../../scripts/attention-eval/lib/report";
import {
	corpusRoot,
	label,
	paint,
	screen,
	STARTED_AT_MS,
	storeSession,
} from "./make-session";

const hostLag = (atMs: number) => ({
	ts: STARTED_AT_MS + atMs,
	kind: "driver",
	name: "host-lag",
	data: { lagMs: 1_500 },
});

describe("sourceRevision", () => {
	it.each(["scripts", "services", "src", "shared"])(
		"notes an uncommitted change under %s",
		(folder) => {
			const repo = mkdtempSync(join(tmpdir(), "rev-"));
			// An inherited GIT_DIR would point these commands at a real repository.
			const env = Object.fromEntries(
				Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
			);
			const git = (...args: string[]) =>
				execFileSync(
					"git",
					["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
					{ cwd: repo, env, stdio: "pipe" },
				);
			for (const name of ["scripts", "services", "src", "shared"]) {
				mkdirSync(join(repo, name));
				writeFileSync(join(repo, name, "a.ts"), "1\n");
			}
			git("init");
			git("add", ".");
			git("commit", "-m", "c", "--no-gpg-sign");

			expect(sourceRevision(join(repo, "scripts"))).toMatch(/^[0-9a-f]{40}$/);
			writeFileSync(join(repo, folder, "a.ts"), "2\n");
			expect(sourceRevision(join(repo, "scripts"))).toMatch(
				/ with uncommitted changes$/,
			);
		},
	);
});

describe("evaluateCorpus limitations", () => {
	it("counts the recorded host pauses per tier", async () => {
		const root = corpusRoot();
		storeSession(root, { id: "a", events: [hostLag(1), hostLag(2)] });
		storeSession(root, {
			id: "b",
			tier: "scripted-model",
			events: [hostLag(1)],
		});

		const { limitations } = await evaluateCorpus({
			corpus: root,
			split: "corpus",
		});

		expect(limitations).toContainEqual(
			expect.stringContaining(
				"Recorded host pauses over 1 s: 2 in real-model, 1 in scripted-model, 0 in no-login recordings.",
			),
		);
	});

	it("calls a held-out run regression data", async () => {
		const root = corpusRoot();
		storeSession(root, { split: "heldout" });
		storeSession(root);
		const limitations = async (split: "corpus" | "heldout") =>
			(await evaluateCorpus({ corpus: root, split })).limitations.join("\n");

		expect(await limitations("heldout")).toContain(
			"regression data, not fresh evidence",
		);
		expect(await limitations("corpus")).not.toContain("regression data");
	});
});

describe("evaluateCorpus sessions of one name", () => {
	it("judges a claim only by the recording it was made in", async () => {
		const dialog = screen(
			"claude",
			"2-1-352-waiting-hook-permissionrequest-bash",
		);
		const size = { cols: dialog.cols, rows: dialog.rows, id: "s1" };
		const root = corpusRoot();
		storeSession(root, {
			...size,
			version: "1.0.0",
			events: [label(500, "waiting", "hook.PermissionRequest")],
		});
		storeSession(root, {
			...size,
			version: "2.0.0",
			events: [label(500, "working", "hook.UserPromptSubmit")],
			cast: [[1, "o", paint(dialog)]],
		});

		const { rows, combinedWaits, tables } = await evaluateCorpus({
			corpus: root,
			split: "corpus",
			provider: "claude",
		});

		const wait = rows.find(
			(r) => r.variant === "candidate" && r.capability === "explicit-waiting",
		);
		expect(wait?.score).toMatchObject({
			truePositives: 0,
			falsePositives: 1,
			misses: 1,
			missedCaseIds: ["claude/1.0.0/s1#1"],
		});
		expect(combinedWaits).toMatchObject({
			"claude candidate matched": 0,
			"claude candidate false positives": 1,
			"claude candidate missed": 1,
		});
		const misses = tables?.find((t) => t.title === "Candidate misses");
		expect(misses?.rows.map((r) => r[1])).toEqual([
			"claude/1.0.0/s1#1",
			"claude/2.0.0/s1#1",
		]);
	});
});

describe("evaluateCorpus timing", () => {
	it("does not time a label that was read off the screen", async () => {
		const working = screen("claude", "2-1-352-working-hook-userpromptsubmit");
		const root = corpusRoot();
		storeSession(root, {
			cols: working.cols,
			rows: working.rows,
			events: [label(500, "working", "screen.spinner")],
			cast: [[1, "o", paint(working)]],
		});

		const { scores } = buildReport(
			await evaluateCorpus({
				corpus: root,
				split: "corpus",
				provider: "claude",
			}),
		);

		expect(
			scores.find(
				(r) => r.variant === "candidate" && r.capability === "working",
			)?.score,
		).toMatchObject({
			truePositives: 1,
			timedMatches: 0,
			untimedMatches: 1,
			p95DelayMs: null,
		});
	});
});
