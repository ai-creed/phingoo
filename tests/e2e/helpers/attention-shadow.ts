/**
 * Runs the app in a sandbox of its own, with fake Claude and Codex terminals,
 * and reads what the attention shadow captured.
 *
 * Nothing here may start a real `claude`, `codex` or `whisper`. Every line a
 * test types goes through `typeLine`, the app is told never to type a stored
 * resume command, its plugins are pointed at files that do not exist, and in the
 * sandbox's shells those names find scripts that only record that they ran.
 */
import {
	expect,
	_electron as electron,
	type ElectronApplication,
	type Page,
} from "@playwright/test";
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export type Provider = "claude" | "codex";

export type Sandbox = {
	root: string;
	home: string;
	userDataDir: string;
	captureDir: string;
	env: Record<string, string>;
	/** The command lines of the stand-in CLIs that were run. */
	agentStarts: () => string[];
	remove: () => void;
};

const FAKE = resolve("tests/e2e/fixtures/fake-agent-tui.mjs");

// What the app looks up by name, itself or through a plugin.
const AGENT_CLIS = ["claude", "codex", "whisper", "ai-cortex"];

export function createSandbox(options: {
	shadow: boolean;
	/** A userData folder made elsewhere, with its own `config.toml`. */
	userDataDir?: string;
	env?: Record<string, string>;
}): Sandbox {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "phg-att-")));
	const home = join(root, "home");
	const userDataDir = options.userDataDir ?? join(root, "ud");
	const captureDir = join(root, "eval");
	const bin = join(root, "bin");
	for (const dir of [home, userDataDir, bin, join(home, ".config")]) {
		mkdirSync(dir, { recursive: true });
	}
	// The whisper stub runs `env node`.
	symlinkSync(process.execPath, join(bin, "node"));
	const started = join(root, "agent-starts");
	for (const name of AGENT_CLIS) {
		writeFileSync(
			join(bin, name),
			`#!/bin/sh\necho "${name} $*" >> '${started}'\nexit 1\n`,
			{ mode: 0o755 },
		);
	}
	// A login shell puts Homebrew ahead of whatever PATH it was given, and the
	// app finds CLIs by asking one. These files are read after that. They also
	// keep zsh from opening its new-user dialog in the terminal.
	for (const file of [".zshrc", ".bashrc", ".bash_profile"]) {
		writeFileSync(join(home, file), `export PATH='${bin}':"$PATH"\n`);
	}
	// A path that does not exist reads as "not installed", with no lookup at
	// all. A folder made elsewhere brings its own whisper section.
	const missing = (plugin: string) =>
		`[plugins.${plugin}]\ninstall_path = "${join(root, "not-installed")}"\n`;
	appendFileSync(
		join(userDataDir, "config.toml"),
		`${options.userDataDir ? "" : missing("whisper")}${missing("cortex")}`,
	);
	writeFileSync(
		join(userDataDir, "settings.json"),
		JSON.stringify({
			version: 1,
			agentResume: "off",
			restorePreference: "alwaysRestore",
		}),
	);

	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		// A developer may have any of the app's variables exported.
		if (value === undefined) continue;
		if (/^(PHINGOO|AI14ALL|AI_WHISPER|TERM_)/.test(key)) continue;
		env[key] = value;
	}
	delete env.CLAUDE_CONFIG_DIR;
	delete env.CODEX_HOME;
	Object.assign(env, {
		HOME: home,
		// What macOS frameworks read instead of HOME.
		CFFIXED_USER_HOME: home,
		ZDOTDIR: home,
		XDG_CONFIG_HOME: join(home, ".config"),
		SHELL: existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/bash",
		PATH: [bin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
		PHINGOO_USER_DATA_PATH: userDataDir,
		PHINGOO_WORKSPACE_STATE_PATH: join(root, "workspace-state.json"),
		PHINGOO_ATTENTION_EVAL_DIR: captureDir,
		...options.env,
	});
	if (options.shadow) env.PHINGOO_ATTENTION_EVAL = "1";

	return {
		root,
		home,
		userDataDir,
		captureDir,
		env,
		agentStarts: () =>
			existsSync(started)
				? readFileSync(started, "utf8").split("\n").filter(Boolean)
				: [],
		remove: () => rmSync(root, { recursive: true, force: true }),
	};
}

export async function launchApp(
	sandbox: Sandbox,
	repoPath: string,
): Promise<{ app: ElectronApplication; page: Page }> {
	const app = await electron.launch({
		args: ["out/main/index.js", "--use-mock-keychain"],
		env: {
			...sandbox.env,
			PHINGOO_E2E_PICK_PATH: repoPath,
			PHINGOO_E2E: "1",
		},
	});
	try {
		return { app, page: await app.firstWindow({ timeout: 60_000 }) };
	} catch (error) {
		await closeSandboxApp(app, sandbox);
		throw error;
	}
}

/** The processes started on the sandbox's userData folder, and no others. */
function processesOn(sandbox: Sandbox): number[] {
	const flag = `--user-data-dir=${sandbox.userDataDir}`;
	return execFileSync("ps", ["-Ao", "pid=,command="], { encoding: "utf8" })
		.split("\n")
		.filter((line) => `${line} `.includes(`${flag} `))
		.map((line) => Number.parseInt(line, 10));
}

/**
 * Closes the app and leaves none of its processes behind. On a busy machine
 * `app.close()` can take long, and a killed app leaves helpers that keep the
 * test worker from ending.
 */
export async function closeSandboxApp(
	app: ElectronApplication,
	sandbox: Sandbox,
): Promise<void> {
	const main = app.process();
	let timer: NodeJS.Timeout | undefined;
	try {
		await Promise.race([
			app.close(),
			new Promise<void>((done) => (timer = setTimeout(done, 30_000))),
		]);
	} finally {
		clearTimeout(timer);
		if (main.exitCode === null && main.signalCode === null) {
			main.kill("SIGKILL");
		}
		await expect
			.poll(() => {
				const left = processesOn(sandbox);
				for (const pid of left) {
					try {
						process.kill(pid, "SIGKILL");
					} catch {
						// It ended by itself in between.
					}
				}
				return left;
			})
			.toEqual([]);
	}
}

export const worktreeNav = (page: Page) =>
	page.getByRole("navigation", { name: "Worktree sessions" });

// The main worktree's row also names the repository; the other one's does not.
const BRANCH = { main: / main$/i, "feature-a": /^feature-a$/i };

export const worktreeButton = (page: Page, branch: keyof typeof BRANCH) =>
	worktreeNav(page).getByRole("button", { name: BRANCH[branch] });

export const worktreeCard = (page: Page, branch: keyof typeof BRANCH) =>
	page.locator(".shell-sidebar__row").filter({
		has: page.getByRole("button", { name: BRANCH[branch] }),
	});

/** Loads the repository and returns the id of the shell it opens with. */
export async function loadRepo(
	page: Page,
	repoPath: string,
	branch: "main" | "feature-a" = "main",
): Promise<string> {
	await page.getByRole("button", { name: "Browse" }).click();
	await expect(page.locator("#repo-path")).toHaveValue(repoPath);
	await page.getByRole("button", { name: "Load" }).click();
	await worktreeButton(page, branch).click({ timeout: 30_000 });
	return shellReady(page);
}

export function visibleTerminalId(page: Page): Promise<string | null> {
	return page.evaluate(
		() =>
			document.querySelector<HTMLElement>(
				'.shell-terminal-pane[aria-hidden="false"]',
			)?.dataset.terminalSessionId ?? null,
	);
}

/** The id of the shell on show, once it is one other than `not` with a prompt. */
export async function shellReady(page: Page, not?: string): Promise<string> {
	let id: string | null = null;
	await expect
		.poll(async () => (id = await visibleTerminalId(page)) ?? not, {
			timeout: 30_000,
		})
		.not.toBe(not);
	await promptShown(page, id!);
	return id!;
}

const terminalIds = (page: Page) =>
	page.evaluate(() =>
		[
			...document.querySelectorAll<HTMLElement>(
				".shell-terminal-pane[data-terminal-session-id]",
			),
		].map((pane) => pane.dataset.terminalSessionId!),
	);

export async function addShell(page: Page): Promise<string> {
	// Shells stand side by side, so the new one is not the only one on show.
	const before = await terminalIds(page);
	await page.getByRole("button", { name: "Add shell" }).click();
	let added: string | undefined;
	await expect
		.poll(async () => {
			added = (await terminalIds(page)).find((id) => !before.includes(id));
			return added;
		})
		.toBeDefined();
	await promptShown(page, added!);
	return added!;
}

/** Waits for the shell's prompt: a line typed earlier would be drawn twice. */
export async function shows(page: Page, id: string, text: string | RegExp) {
	const tree = page.locator(
		`.shell-terminal-pane[data-terminal-session-id="${id}"] .xterm-accessibility-tree`,
	);
	await expect(tree.first()).toContainText(text, { timeout: 30_000 });
}

const promptShown = (page: Page, id: string) => shows(page, id, /[%$#]/);

/**
 * Puts another worktree on show, so that the app no longer counts the terminal's
 * output as seen.
 *
 * `drawn` is text of the screen the terminal holds now. The app classifies output
 * a chunk at a time and drops a whole chunk that carries the CLI's mode footer,
 * so that screen has to have been read before the next one is drawn: on a busy
 * machine the two can otherwise arrive together and the next one goes unnoticed.
 */
export async function lookAway(
	page: Page,
	id: string,
	branch: "main" | "feature-a",
	drawn: string,
) {
	await shows(page, id, drawn);
	await worktreeButton(page, branch).click();
	await expect.poll(() => visibleTerminalId(page)).not.toBe(id);
}

const sendInput = (page: Page, id: string, data: string) =>
	page.evaluate(
		([sid, text]) => window.phingoo.terminals.sendInput(sid!, text!),
		[id, data],
	);

const AGENT_COMMAND = /^\s*(claude|codex|whisper)(\s|$)/;

export async function typeLine(page: Page, id: string, line: string) {
	if (AGENT_COMMAND.test(line)) {
		throw new Error(`a test must not run ${line}`);
	}
	await sendInput(page, id, `${line}\r`);
}

/** Returns once the shell has run a command of its own in the terminal. */
export async function shellAnswers(page: Page, id: string) {
	// The typed line does not itself hold the text that is waited for.
	await typeLine(page, id, " echo shell-$((40 + 2))");
	await shows(page, id, "shell-42");
}

export const pressEnter = (page: Page, id: string) => sendInput(page, id, "\r");

/**
 * Has the app take the shell for an agent's, as the title a real CLI sets does.
 * A title it already has is no change, hence the other one first.
 */
export async function markAgent(
	page: Page,
	id: string,
	provider: Provider,
	branch: "main" | "feature-a" = "main",
	count = 1,
) {
	await typeLine(
		page,
		id,
		` printf '\\033]0;shell\\007\\033]0;${provider}\\007'`,
	);
	await expect(
		worktreeCard(page, branch).locator(
			`.shell-sidebar__provider-badge[data-provider="${provider}"]`,
		),
	).toHaveCount(count, { timeout: 20_000 });
}

/** Returns once the fake has drawn its first screen. */
export async function startFake(
	page: Page,
	sandbox: Sandbox,
	id: string,
	fake: {
		provider: Provider;
		screens: readonly string[];
		conversation?: string;
		reply?: "ask" | "done" | "error";
	},
) {
	const args = [process.execPath, FAKE].map((path) => `'${path}'`);
	args.push(fake.provider);
	if (fake.conversation) {
		args.push(`--conversation=${fake.conversation}`, `--reply=${fake.reply}`);
	}
	args.push(...fake.screens);
	const before = draws(sandbox, id).length;
	await typeLine(page, id, ` ${args.join(" ")}`);
	await expect
		.poll(() => draws(sandbox, id).length, { timeout: 20_000 })
		.toBeGreaterThan(before);
}

function draws(sandbox: Sandbox, id: string): string[] {
	const file = join(sandbox.home, "fake-draws", id);
	return existsSync(file)
		? readFileSync(file, "utf8").split("\n").filter(Boolean)
		: [];
}

/** Presses Enter and returns once the fake has drawn `screen`, or `"left"`. */
export async function advance(
	page: Page,
	sandbox: Sandbox,
	id: string,
	screen: string,
) {
	const before = draws(sandbox, id).length;
	await pressEnter(page, id);
	await expect
		.poll(() => draws(sandbox, id).slice(before), { timeout: 20_000 })
		.toEqual([screen]);
}

// --- MCP ---

async function withMcp<T>(
	sandbox: Sandbox,
	use: (client: Client) => Promise<T>,
): Promise<T> {
	const file = join(sandbox.userDataDir, "phingoo", "mcp-port");
	await expect.poll(() => existsSync(file), { timeout: 20_000 }).toBe(true);
	const port = readFileSync(file, "utf8").trim();
	const client = new Client({ name: "e2e-shadow", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)),
	);
	try {
		return await use(client);
	} finally {
		await client.close();
	}
}

/** Calls the tool until the renderer's bridge takes it. */
async function callTool(
	sandbox: Sandbox,
	name: string,
	args: Record<string, unknown>,
) {
	await withMcp(sandbox, async (client) => {
		await expect
			.poll(
				async () => {
					const result = await client.callTool({ name, arguments: args });
					const [first] = result.content as { text: string }[];
					return JSON.parse(first!.text) as unknown;
				},
				{ timeout: 20_000 },
			)
			.toMatchObject({ ok: true });
	});
}

export const reportStatus = (
	sandbox: Sandbox,
	worktreePath: string,
	state: "active" | "waiting" | "ready",
	task: string,
) =>
	callTool(sandbox, "report_session_status", {
		worktreePath,
		state,
		summary: `e2e ${state}`,
		nextAction: null,
		task,
	});

/** Registers the conversation as its agent would. It is never typed. */
export const registerConversation = (
	sandbox: Sandbox,
	worktreePath: string,
	terminalSessionId: string,
	provider: Provider,
	conversationId: string,
) =>
	callTool(sandbox, "register_agent_session", {
		worktreePath,
		terminalSessionId,
		provider,
		resumeCommand:
			provider === "claude"
				? `claude --resume ${conversationId}`
				: `codex resume ${conversationId}`,
	});

// --- The capture folder ---

export type Captured = {
	type: string;
	terminalSessionId?: string;
	state?: string;
	rule?: string;
};

export function captures(sandbox: Sandbox): Captured[] {
	const dir = sandbox.captureDir;
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((name) => name.startsWith("events-"))
		.sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
		.flatMap((name) =>
			readFileSync(join(dir, name), "utf8")
				.split("\n")
				// A line still being written has no newline yet.
				.slice(0, -1)
				.map((line) => JSON.parse(line) as Captured),
		);
}

export const candidates = (sandbox: Sandbox, id: string) =>
	captures(sandbox).filter(
		(r) => r.type === "candidate" && r.terminalSessionId === id,
	);

/** Waits for the terminal's last candidate to be in `state`. */
export async function candidateBecomes(
	sandbox: Sandbox,
	id: string,
	state: string,
) {
	await expect
		.poll(() => candidates(sandbox, id).at(-1)?.state, { timeout: 20_000 })
		.toBe(state);
}
