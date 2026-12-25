import { join } from "node:path";
import { buildStdinHookCommand } from "../hook-command.js";
import { planCodexNotify } from "./codex-notify.js";
import { planJsonHooks, type JsonHookSpec } from "./json-hooks.js";
import type { EditPlan, HookInstallAction, HookTargetId } from "./types.js";

// One entry per CLI whose user-level hook configuration format was checked
// against an installed copy of that CLI (see the table in
// docs/superpowers/specs/2026-12-25-attention-hooks-and-plugins.md). A CLI is
// not added here on the strength of a blog post.

export type TargetFile = {
	path: string;
	plan(text: string | null, action: HookInstallAction): EditPlan;
};

export type HookTarget = {
	id: HookTargetId;
	label: string;
	/** Directory whose existence means "this CLI is used on this machine". */
	configDir(home: string, env: Record<string, string | undefined>): string;
	files(ctx: {
		home: string;
		env: Record<string, string | undefined>;
		version: string | null;
	}): TargetFile[];
	notes(ctx: { version: string | null }): string[];
};

export function versionAtLeast(version: string | null, min: string): boolean {
	if (!version) return false;
	const m = /(\d+)\.(\d+)\.(\d+)/.exec(version);
	if (!m) return false;
	const a = m.slice(1).map(Number);
	const b = min.split(".").map(Number);
	for (let i = 0; i < 3; i++) {
		if (a[i] !== b[i]) return a[i] > b[i];
	}
	return true;
}

function spec(
	cli: string,
	events: readonly string[],
	extra: Record<string, unknown>,
	reply: string | null = null,
): JsonHookSpec {
	return {
		entries: events.map((event) => ({
			event,
			hook: {
				type: "command",
				command: buildStdinHookCommand({ cli, event, reply }),
				...extra,
			},
		})),
	};
}

// --- Claude Code ---------------------------------------------------------

/** Accepted by every Claude Code version that has hooks. */
export const CLAUDE_BASE_EVENTS = [
	"SessionStart",
	"UserPromptSubmit",
	"PreToolUse",
	"PostToolUse",
	"Notification",
	"Stop",
	"SubagentStop",
	"SessionEnd",
] as const;

/**
 * Newer events, each with the first version we will write it for. Claude
 * Code validates settings.json, so an event name an older version does not
 * know must not be written for it. 2.1.358 is the version these were run
 * against; the 2.1.0 floor for the first two is from release notes we could
 * not re-check offline, which is why an unknown version gets none of them.
 */
export const CLAUDE_VERSIONED_EVENTS: ReadonlyArray<{
	event: string;
	min: string;
}> = [
	{ event: "PermissionRequest", min: "2.1.0" },
	{ event: "PostToolUseFailure", min: "2.1.0" },
	{ event: "StopFailure", min: "2.1.358" },
];

export function claudeEvents(version: string | null): string[] {
	return [
		...CLAUDE_BASE_EVENTS,
		...CLAUDE_VERSIONED_EVENTS.filter((e) =>
			versionAtLeast(version, e.min),
		).map((e) => e.event),
	];
}

const claude: HookTarget = {
	id: "claude",
	label: "Claude Code",
	configDir: (home, env) => env.CLAUDE_CONFIG_DIR || join(home, ".claude"),
	files: ({ home, env, version }) => [
		{
			path: join(
				env.CLAUDE_CONFIG_DIR || join(home, ".claude"),
				"settings.json",
			),
			// timeout is in seconds
			plan: (text, action) =>
				planJsonHooks(
					text,
					spec("claude", claudeEvents(version), { timeout: 5 }),
					action,
				),
		},
	],
	notes: ({ version }) =>
		versionAtLeast(version, "2.1.0")
			? []
			: [
					"Claude Code version unknown or older than 2.1.0: PermissionRequest is not installed; permission prompts are still reported through Notification.",
				],
};

// --- Codex ---------------------------------------------------------------

export const CODEX_HOOK_EVENTS = [
	"SessionStart",
	"UserPromptSubmit",
	"PreToolUse",
	"PermissionRequest",
	"PostToolUse",
	"Stop",
	"Interrupt",
	"SessionEnd",
] as const;

/** Codex clamps SessionEnd / Interrupt hooks to 3 s and warns above that. */
export const CODEX_HOOK_TIMEOUT_SEC = 3;

const codex: HookTarget = {
	id: "codex",
	label: "Codex",
	configDir: (home, env) => env.CODEX_HOME || join(home, ".codex"),
	files: ({ home, env }) => {
		const dir = env.CODEX_HOME || join(home, ".codex");
		return [
			{ path: join(dir, "config.toml"), plan: planCodexNotify },
			{
				// Lifecycle hooks; a Codex too old to have them never reads this file.
				path: join(dir, "hooks.json"),
				plan: (text, action) =>
					planJsonHooks(
						text,
						spec("codex", CODEX_HOOK_EVENTS, {
							timeout: CODEX_HOOK_TIMEOUT_SEC,
						}),
						action,
					),
			},
		];
	},
	notes: () => [
		"Codex asks you to review new hooks before it runs them: open /hooks in Codex once after installing. `notify` (turn finished) works without that step.",
	],
};

// --- Gemini CLI ----------------------------------------------------------

export const GEMINI_HOOK_EVENTS = [
	"SessionStart",
	"BeforeAgent",
	"BeforeTool",
	"AfterTool",
	"Notification",
	"AfterAgent",
	"SessionEnd",
] as const;

const gemini: HookTarget = {
	id: "gemini",
	label: "Gemini CLI",
	configDir: (home) => join(home, ".gemini"),
	files: ({ home }) => [
		{
			path: join(home, ".gemini", "settings.json"),
			// timeout is in milliseconds; a no-op hook must still print JSON
			plan: (text, action) =>
				planJsonHooks(
					text,
					spec(
						"gemini",
						GEMINI_HOOK_EVENTS,
						{ name: "phingoo-attention", timeout: 5000 },
						"{}",
					),
					action,
				),
		},
	],
	notes: () => [],
};

// --- Qwen Code -----------------------------------------------------------

export const QWEN_HOOK_EVENTS = [
	"SessionStart",
	"UserPromptSubmit",
	"PreToolUse",
	"PermissionRequest",
	"PostToolUse",
	"PostToolUseFailure",
	"Notification",
	"Stop",
	"StopFailure",
	"SessionEnd",
] as const;

const qwen: HookTarget = {
	id: "qwen",
	label: "Qwen Code",
	configDir: (home) => join(home, ".qwen"),
	files: ({ home }) => [
		{
			path: join(home, ".qwen", "settings.json"),
			plan: (text, action) =>
				planJsonHooks(
					text,
					spec("qwen", QWEN_HOOK_EVENTS, {
						name: "phingoo-attention",
						timeout: 5,
					}),
					action,
				),
		},
	],
	notes: () => [],
};

export const HOOK_TARGETS: readonly HookTarget[] = [
	claude,
	codex,
	gemini,
	qwen,
];
