// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildStdinHookCommand } from "../../../../services/attention/hook-command";
import {
	hasPhingooJsonHooks,
	planJsonHooks,
	type JsonHookSpec,
} from "../../../../services/attention/hook-installer/json-hooks";

const spec: JsonHookSpec = {
	entries: ["Stop", "Notification"].map((event) => ({
		event,
		hook: {
			type: "command",
			command: buildStdinHookCommand({ cli: "claude", event }),
			timeout: 5,
		},
	})),
};
const after = (
	text: string | null,
	action: "install" | "uninstall" = "install",
) => {
	const plan = planJsonHooks(text, spec, action);
	if (!plan.ok) throw new Error(plan.error);
	return plan.after;
};

describe("planJsonHooks", () => {
	it("creates the hooks section in an empty or missing file", () => {
		for (const start of [null, "", "{}\n"]) {
			const out = JSON.parse(after(start) ?? "");
			expect(Object.keys(out.hooks)).toEqual(["Stop", "Notification"]);
			expect(out.hooks.Stop).toHaveLength(1);
			expect(out.hooks.Stop[0].hooks[0]).toMatchObject({
				type: "command",
				timeout: 5,
			});
		}
	});

	it("keeps the user's hooks, unknown keys, key order and indentation", () => {
		const user = `{
    "theme": "dark",
    "hooks": {
        "Stop": [
            {
                "hooks": [
                    {
                        "type": "command",
                        "command": "say done"
                    }
                ]
            }
        ],
        "PreToolUse": [
            {
                "matcher": "Bash",
                "hooks": [
                    {
                        "type": "command",
                        "command": "./guard.sh"
                    }
                ]
            }
        ]
    },
    "permissions": {
        "allow": [
            "Read"
        ]
    },
    "futureKey": [
        1,
        2
    ]
}
`;
		const out = after(user) ?? "";
		const parsed = JSON.parse(out);
		expect(Object.keys(parsed)).toEqual([
			"theme",
			"hooks",
			"permissions",
			"futureKey",
		]);
		expect(parsed.hooks.Stop[0]).toEqual({
			hooks: [{ type: "command", command: "say done" }],
		});
		expect(parsed.hooks.Stop).toHaveLength(2);
		expect(parsed.hooks.PreToolUse).toEqual(JSON.parse(user).hooks.PreToolUse);
		expect(parsed.hooks.Notification).toHaveLength(1);
		expect(out).toContain('\n    "theme": "dark"'); // 4-space indent kept
		expect(out.endsWith("}\n")).toBe(true);
		// …and uninstall gives the user's file back, byte for byte.
		expect(after(out, "uninstall")).toBe(user);
	});

	it("installing twice changes nothing", () => {
		const once = after('{"a":1}');
		expect(after(once)).toBe(once);
	});

	it("does not reformat a file it has nothing to change in", () => {
		const odd = '{ "hooks": {},\n\n   "x": [1,2] }';
		expect(after(odd, "uninstall")).toBe(odd);
	});

	it("replaces an outdated entry of ours instead of adding a second one", () => {
		const old = JSON.stringify({
			hooks: {
				Stop: [
					{
						hooks: [
							{
								type: "command",
								command: "sh -c 'old' phingoo-attention-hook-v0",
							},
						],
					},
					{ hooks: [{ type: "command", command: "user-thing" }] },
				],
			},
		});
		const parsed = JSON.parse(after(old) ?? "");
		expect(parsed.hooks.Stop).toHaveLength(2);
		expect(parsed.hooks.Stop[0].hooks[0].command).toBe("user-thing");
		expect(parsed.hooks.Stop[1].hooks[0].command).toContain(
			"phingoo-attention-hook-v1",
		);
	});

	it("uninstall removes only tagged hooks, even from a group the user merged them into", () => {
		const ours = {
			type: "command",
			command: buildStdinHookCommand({ cli: "claude", event: "Stop" }),
		};
		const mixed = JSON.stringify({
			hooks: {
				Stop: [
					{ matcher: "", hooks: [{ type: "command", command: "mine" }, ours] },
				],
				Notification: [{ hooks: [ours] }],
				disabled: ["some-hook"],
			},
			other: true,
		});
		expect(hasPhingooJsonHooks(mixed)).toBe(true);
		const out = JSON.parse(after(mixed, "uninstall") ?? "");
		expect(out).toEqual({
			hooks: {
				Stop: [{ matcher: "", hooks: [{ type: "command", command: "mine" }] }],
				disabled: ["some-hook"],
			},
			other: true,
		});
		expect(hasPhingooJsonHooks(JSON.stringify(out))).toBe(false);
	});

	it("removes the hooks section it filled; an empty one it never touched stays", () => {
		// Structural removal re-serializes (the byte-exact path is the
		// installer's restore point, tested in installer.test.ts).
		expect(JSON.parse(after(after('{"a":1}'), "uninstall") ?? "")).toEqual({
			a: 1,
		});
		const emptyHooks = '{\n  "hooks": {}\n}\n';
		expect(after(emptyHooks, "uninstall")).toBe(emptyHooks);
	});

	it("keeps CRLF line endings", () => {
		const out = after('{\r\n  "a": 1\r\n}\r\n') ?? "";
		expect(out).toContain("\r\n");
		expect(out.replace(/\r\n/g, "")).not.toContain("\n");
	});

	it("refuses files it cannot edit safely", () => {
		const bad = (text: string) => planJsonHooks(text, spec, "install");
		expect(bad("{ // comment\n}")).toMatchObject({ ok: false });
		expect(bad("[1,2]")).toMatchObject({
			ok: false,
			error: "top level is not a JSON object",
		});
		expect(bad('{"hooks": []}')).toMatchObject({ ok: false });
		expect(bad('{"hooks": {"Stop": "x"}}')).toMatchObject({
			ok: false,
			error: '"hooks.Stop" is not an array',
		});
		expect(bad('{"hooks": {"Stop": [')).toMatchObject({ ok: false });
	});
});
