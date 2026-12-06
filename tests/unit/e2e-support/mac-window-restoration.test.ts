import { describe, expect, it } from "vitest";
import {
	disableMacWindowRestoration,
	restoreMacWindowRestoration,
	type DefaultsRun,
} from "../../e2e/fixtures/mac-window-restoration";

const DOMAIN = "com.github.Electron";
const KEY = "ApplePersistenceIgnoreState";

/** What `defaults` prints for a missing key (current macOS, then older releases). */
const MISSING_CURRENT = `Error: Could not find key '${KEY}' in domain '${DOMAIN}'.\n`;
const MISSING_OLDER = `The domain/default pair of (${DOMAIN}, ${KEY}) does not exist\n`;

/** A fake `defaults` over one in-memory value; `undefined` = key absent. */
function fakeDefaults(
	initial: { type: string; value: string } | undefined,
	missingMessage = MISSING_CURRENT,
) {
	let current = initial;
	const calls: string[][] = [];
	const run: DefaultsRun = (args) => {
		calls.push(args);
		const [verb, domain, key] = args;
		expect([domain, key]).toEqual([DOMAIN, KEY]);
		const missing = (): never => {
			throw Object.assign(new Error("Command failed"), {
				status: 1,
				stderr: missingMessage,
			});
		};
		if (verb === "read-type") {
			if (!current) return missing();
			return `Type is ${current.type}\n`;
		}
		if (verb === "read") {
			if (!current) return missing();
			return `${current.value}\n`;
		}
		if (verb === "write") {
			current = { type: "boolean", value: args[4] === "YES" ? "1" : "0" };
			return "";
		}
		if (verb === "delete") {
			if (!current) return missing();
			current = undefined;
			return "";
		}
		throw new Error(`unexpected ${verb}`);
	};
	return { run, calls, current: () => current };
}

describe("mac window restoration for the e2e run", () => {
	it("restores absence: the key is deleted again after the run", () => {
		const env: NodeJS.ProcessEnv = {};
		const d = fakeDefaults(undefined);
		disableMacWindowRestoration({ platform: "darwin", env, run: d.run });
		expect(d.current()).toEqual({ type: "boolean", value: "1" });
		restoreMacWindowRestoration({ platform: "darwin", env, run: d.run });
		expect(d.current()).toBeUndefined();
	});

	it("recognises the older macOS wording for a missing key", () => {
		const env: NodeJS.ProcessEnv = {};
		const d = fakeDefaults(undefined, MISSING_OLDER);
		disableMacWindowRestoration({ platform: "darwin", env, run: d.run });
		expect(d.current()?.value).toBe("1");
		restoreMacWindowRestoration({ platform: "darwin", env, run: d.run });
		expect(d.current()).toBeUndefined();
	});

	it("restores an earlier NO exactly", () => {
		const env: NodeJS.ProcessEnv = {};
		const d = fakeDefaults({ type: "boolean", value: "0" });
		disableMacWindowRestoration({ platform: "darwin", env, run: d.run });
		expect(d.current()?.value).toBe("1");
		restoreMacWindowRestoration({ platform: "darwin", env, run: d.run });
		expect(d.current()).toEqual({ type: "boolean", value: "0" });
	});

	it("leaves an earlier YES as YES", () => {
		const env: NodeJS.ProcessEnv = {};
		const d = fakeDefaults({ type: "boolean", value: "1" });
		disableMacWindowRestoration({ platform: "darwin", env, run: d.run });
		restoreMacWindowRestoration({ platform: "darwin", env, run: d.run });
		expect(d.current()).toEqual({ type: "boolean", value: "1" });
	});

	it("never touches a non-boolean value it could not restore exactly", () => {
		const env: NodeJS.ProcessEnv = {};
		const d = fakeDefaults({ type: "string", value: "custom" });
		disableMacWindowRestoration({ platform: "darwin", env, run: d.run });
		restoreMacWindowRestoration({ platform: "darwin", env, run: d.run });
		expect(d.current()).toEqual({ type: "string", value: "custom" });
		expect(d.calls.map((c) => c[0])).toEqual(["read-type"]);
	});

	it("does nothing when the prior state cannot be read", () => {
		const env: NodeJS.ProcessEnv = {};
		const calls: string[][] = [];
		const run: DefaultsRun = (args) => {
			calls.push(args);
			throw Object.assign(new Error("boom"), { status: 2, stderr: "boom" });
		};
		disableMacWindowRestoration({ platform: "darwin", env, run });
		restoreMacWindowRestoration({ platform: "darwin", env, run });
		expect(calls.map((c) => c[0])).toEqual(["read-type"]);
	});

	it("teardown without a recorded setup changes nothing", () => {
		const d = fakeDefaults(undefined);
		restoreMacWindowRestoration({ platform: "darwin", env: {}, run: d.run });
		expect(d.calls).toEqual([]);
	});

	it("is a no-op off macOS", () => {
		const env: NodeJS.ProcessEnv = {};
		const d = fakeDefaults(undefined);
		disableMacWindowRestoration({ platform: "linux", env, run: d.run });
		restoreMacWindowRestoration({ platform: "linux", env, run: d.run });
		expect(d.calls).toEqual([]);
	});
});
