// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CORRUPT_JOURNAL_ERROR,
	InstallAttemptStore,
} from "../../../services/review/agent-skill-installer/install-attempt-store.js";

const NOW = new Date("2026-12-05T10:20:30.000Z");

describe("InstallAttemptStore", () => {
	let dir: string;
	let file: string;
	const makeStore = () => new InstallAttemptStore(file, () => NOW);

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "install-attempts-"));
		file = join(dir, "install-attempts.json");
	});
	afterEach(async () => {
		await chmod(dir, 0o700).catch(() => {});
		await rm(dir, { recursive: true, force: true });
	});

	const corruptCopies = async () =>
		(await readdir(dir)).filter((e) => e.includes(".corrupt-"));

	it("returns ok {} when the file is missing", async () => {
		expect(await makeStore().load()).toEqual({ kind: "ok", entries: {} });
	});

	it("begin records an entry with a null error", async () => {
		const store = makeStore();
		await store.begin("claude-code");
		expect(await store.load()).toEqual({
			kind: "ok",
			entries: {
				"claude-code": { startedAt: NOW.toISOString(), error: null },
			},
		});
		expect((await readdir(dir)).some((e) => e.includes(".tmp-"))).toBe(false);
	});

	it("fail sets the error, creating the entry if missing", async () => {
		const store = makeStore();
		await store.fail("codex", "boom");
		await store.begin("claude-code");
		await store.fail("claude-code", "bad");
		expect(await store.load()).toEqual({
			kind: "ok",
			entries: {
				codex: { startedAt: NOW.toISOString(), error: "boom" },
				"claude-code": { startedAt: NOW.toISOString(), error: "bad" },
			},
		});
	});

	it("drops a removed provider's entry and keeps the others", async () => {
		const codex = { startedAt: NOW.toISOString(), error: "boom" };
		await writeFile(
			file,
			JSON.stringify({ ezio: { startedAt: "x", error: null }, codex }),
			"utf-8",
		);
		const store = makeStore();
		expect(await store.load()).toEqual({ kind: "ok", entries: { codex } });
		await store.begin("claude-code");
		expect(
			Object.keys(JSON.parse(await readFile(file, "utf-8"))).sort(),
		).toEqual(["claude-code", "codex"]);
		expect(await corruptCopies()).toHaveLength(0);
	});

	it("still reports corrupt for a top-level array", async () => {
		await writeFile(file, "[]", "utf-8");
		expect(await makeStore().load()).toEqual({ kind: "corrupt" });
	});

	it("clear removes only that id", async () => {
		const store = makeStore();
		await store.begin("claude-code");
		await store.begin("codex");
		await store.clear("claude-code");
		const snap = await store.load();
		expect(snap.kind === "ok" && Object.keys(snap.entries)).toEqual(["codex"]);
	});

	it("reports corrupt for invalid JSON and load never writes", async () => {
		await writeFile(file, "{not valid", "utf-8");
		expect(await makeStore().load()).toEqual({ kind: "corrupt" });
		expect(await readFile(file, "utf-8")).toBe("{not valid");
		expect(await readdir(dir)).toEqual(["install-attempts.json"]);
	});

	it("reports corrupt for a schema mismatch", async () => {
		await writeFile(file, JSON.stringify({ codex: { startedAt: 1 } }), "utf-8");
		expect(await makeStore().load()).toEqual({ kind: "corrupt" });
	});

	it("reports corrupt on a read error other than ENOENT", async () => {
		await mkdir(file);
		expect(await makeStore().load()).toEqual({ kind: "corrupt" });
	});

	it("materialises all providers as incomplete when mutating a corrupt file", async () => {
		await writeFile(file, "{not valid", "utf-8");
		const store = makeStore();
		await store.begin("claude-code");
		expect(await corruptCopies()).toHaveLength(1);
		const copy = (await corruptCopies())[0]!;
		expect(copy).toBe("install-attempts.json.corrupt-2026-12-05T10-20-30.000Z");
		expect(await readFile(join(dir, copy), "utf-8")).toBe("{not valid");
		expect(await store.load()).toEqual({
			kind: "ok",
			entries: {
				"claude-code": { startedAt: NOW.toISOString(), error: null },
				codex: { startedAt: NOW.toISOString(), error: CORRUPT_JOURNAL_ERROR },
			},
		});
	});

	it("keeps the other providers incomplete across restart after begin+clear", async () => {
		await writeFile(file, "{not valid", "utf-8");
		const store = makeStore();
		await store.begin("claude-code");
		await store.clear("claude-code");
		const expected = {
			kind: "ok",
			entries: {
				codex: { startedAt: NOW.toISOString(), error: CORRUPT_JOURNAL_ERROR },
			},
		};
		expect(await store.load()).toEqual(expected);
		expect(await makeStore().load()).toEqual(expected);
	});

	it.skipIf(process.getuid?.() === 0)(
		"rejects and leaves the file corrupt when materialising cannot write",
		async () => {
			await writeFile(file, "{not valid", "utf-8");
			await chmod(dir, 0o500);
			try {
				await expect(makeStore().begin("claude-code")).rejects.toThrow();
			} finally {
				await chmod(dir, 0o700);
			}
			expect(await readFile(file, "utf-8")).toBe("{not valid");
			expect(await makeStore().load()).toEqual({ kind: "corrupt" });
		},
	);

	it("persists concurrent mutations from one store", async () => {
		const store = makeStore();
		await Promise.all([store.begin("codex"), store.begin("claude-code")]);
		const snap = await makeStore().load();
		expect(snap.kind === "ok" && Object.keys(snap.entries).sort()).toEqual([
			"claude-code",
			"codex",
		]);
	});
});
