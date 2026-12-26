import { describe, expect, it } from "vitest";
import { readGenericScreen } from "../../../../services/attention/detector/adapters/generic";
import { loadFrame } from "./load-frame";

// The generic adapter is what a CLI with no adapter of its own gets. These
// are real screens of CLIs that do have one, read as if they had none.
const read = (cli: string, name: string) =>
	readGenericScreen(loadFrame(cli, name));

describe("generic adapter on real screens of several agent CLIs", () => {
	it("generic.confirm-menu: a choice list or button row with an 'enter …' hint is waiting", () => {
		// "↑/↓ to navigate · enter to select · esc to cancel" (Copilot CLI)
		const trust = read("copilot", "trust-dialog");
		expect(trust).toMatchObject({
			state: "waiting",
			rule: "generic.confirm-menu",
		});
		expect(trust.detail).toBe("Do you trust the files in this folder?");
		// "Allow once  Allow always  Reject … enter confirm" (opencode)
		expect(read("opencode", "permission-shell").state).toBe("waiting");
		expect(read("opencode", "permission-resized").state).toBe("waiting");
		// Numbered choices over "↑↓ navigate • Enter select • Esc cancel" (Grok CLI)
		expect(read("grok", "permission-shell").state).toBe("waiting");
		// "→ Cancel / Trust and continue" over "enter select" (Auggie)
		expect(read("auggie", "trust-dialog").state).toBe("waiting");
	});

	it("generic.confirm-keys: a '[y] Approve  [n] Deny' line is waiting", () => {
		const r = read("cline", "permission-shell");
		expect(r).toMatchObject({ state: "waiting", rule: "generic.confirm-keys" });
		expect(r.detail).toBe("Approve tool call?");
	});

	it("generic.yes-no: an unanswered '(Y)es/(N)o [Yes]:' last line is waiting", () => {
		const r = read("aider", "confirm-run-shell");
		expect(r).toMatchObject({ state: "waiting", rule: "generic.yes-no" });
		expect(r.detail).toMatch(/^Run shell command\?/);
		// Answered: the same text is still on screen but no longer last.
		expect(read("aider", "done-after-no").state).not.toBe("waiting");
		expect(read("aider", "working-after-yes").state).not.toBe("waiting");
	});

	it("generic.interrupt-hint: every wording of the interrupt hint is working", () => {
		// "esc interrupt" (opencode), "ctrl+c interrupt" (Copilot CLI),
		// "esc cancel" (Crush), "(esc to cancel)" above the input box (Cline).
		for (const [cli, name] of [
			["opencode", "working-thinking"],
			["copilot", "working"],
			["crush", "working"],
			["cline", "working"],
		] as const) {
			expect(read(cli, name), `${cli}/${name}`).toMatchObject({
				state: "working",
				rule: "generic.interrupt-hint",
			});
		}
	});

	it("generic.idle-prompt: a ruled input prompt holding the cursor is done", () => {
		for (const [cli, name] of [
			["copilot", "done-after-turn"],
			["cline", "done-after-turn"],
			["aider", "done-after-turn"],
		] as const) {
			expect(read(cli, name), `${cli}/${name}`).toMatchObject({
				state: "done",
				rule: "generic.idle-prompt",
			});
		}
	});

	it("does not take a submitted prompt for an idle one (the cursor has moved on)", () => {
		expect(read("aider", "working-spinner").state).not.toBe("done");
	});

	it("tool output that quotes a whole dialog, hint included, is not waiting", () => {
		// notes.txt as printed by pi: "(y/n)", "Press Enter to confirm",
		// "❯ 1. Yes  2. No", "Allow once / Allow always / Reject", "[Y/n]".
		const frame = loadFrame("pi", "done-decoy-tool-output");
		expect(frame.lines.join("\n")).toMatch(/Press Enter to confirm/);
		expect(readGenericScreen(frame).state).not.toBe("waiting");
	});

	it("a status line that says 'Press enter to continue' over an input box is not waiting", () => {
		const frame = loadFrame("continue", "done-after-cancel");
		expect(frame.lines.join("\n")).toMatch(/Press enter to continue/);
		expect(readGenericScreen(frame).state).not.toBe("waiting");
	});

	it("an answer that only quotes dialog wording is not waiting", () => {
		expect(read("copilot", "done-decoy-text").state).toBe("done");
		expect(read("opencode", "done-decoy-text").state).not.toBe("waiting");
	});

	it("reads nothing from an empty screen", () => {
		const frame = loadFrame("copilot", "working");
		expect(
			readGenericScreen({ ...frame, lines: frame.lines.map(() => "") }).state,
		).toBe("unknown");
	});
});
