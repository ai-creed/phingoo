import { mkdir, mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	appStateRoot,
	rootToName,
} from "../../../../services/plugins/whisper/auto-runs/state-root";

const whispers = (home: string) => join(home, ".ai-whisper");

describe("appStateRoot", () => {
	const cwd = resolve("/app");
	const home = resolve("/home");
	it.each([
		[
			"resolves a relative root against the app's directory",
			"s",
			join(cwd, "s"),
		],
		["keeps an absolute root", resolve("/state"), resolve("/state")],
		["is whisper's default when none is set", undefined, whispers(home)],
		["is whisper's default when an empty one is set", "", whispers(home)],
	])("%s", (_name, configured, expected) => {
		expect(appStateRoot({ configured, cwd, home })).toBe(expected);
	});
});

describe("rootToName", () => {
	it("rootToName compares resolved directories", async () => {
		const home = await mkdtemp(join(tmpdir(), "sr-"));
		const own = join(home, ".ai-whisper");
		const other = join(home, "other");
		const link = join(home, "link");
		await mkdir(own);
		await mkdir(other);
		await symlink(own, link);

		expect(await rootToName({ stateRoot: link, env: {}, home })).toBeNull();
		expect(await rootToName({ stateRoot: other, env: {}, home })).toBe(other);
		expect(
			await rootToName({
				stateRoot: other,
				env: { AI_WHISPER_STATE_ROOT: other },
				home,
			}),
		).toBeNull();
		expect(
			await rootToName({
				stateRoot: own,
				env: { AI_WHISPER_STATE_ROOT: other },
				home,
			}),
		).toBe(own);
	});

	it("compares a root that does not exist as written", async () => {
		const home = await mkdtemp(join(tmpdir(), "sr-"));
		const own = join(home, ".ai-whisper");
		const gone = join(home, "gone");

		expect(await rootToName({ stateRoot: own, env: {}, home })).toBeNull();
		expect(await rootToName({ stateRoot: gone, env: {}, home })).toBe(gone);
	});
});
