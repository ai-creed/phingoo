import { describe, expect, it } from "vitest";
import {
	AgentStateDetector,
	frameFromText,
	resolveAdapter,
} from "../../../services/attention/detector";
import { claudeAdapter } from "../../../services/attention/detector/adapters/claude";

const SPINNER = `⏺ Bash(node a.js)\n\n✻ Cooking… (12s · ↓ 1.2k tokens · esc to interrupt)\n\n────────────────────\n❯ \n────────────────────\n  ? for shortcuts`;
const IDLE = `⏺ The output is 1.\n\n────────────────────\n❯ \n────────────────────\n  ? for shortcuts`;
const TRUST = `────────────────────\n Trust this folder?\n\n /tmp/repo\n\n ❯ No, exit\n   Yes, I trust this folder\n\n enter to confirm · esc to cancel`;

describe("AgentStateDetector", () => {
	it("believes a spinner at once and the idle prompt only after it settles", () => {
		const d = new AgentStateDetector(claudeAdapter);
		expect(d.pushFrame(frameFromText(SPINNER), 1000).state).toBe("working");
		expect(d.pushFrame(frameFromText(IDLE), 2000).state).toBe("working");
		expect(d.nextDeadline()).toBe(2000 + claudeAdapter.settle.done);
		const v = d.poll(2000 + claudeAdapter.settle.done);
		expect(v.state).toBe("done");
		expect(v.since).toBe(2000);
	});

	it("does not flip to done in the gap between two tool calls", () => {
		const d = new AgentStateDetector(claudeAdapter);
		d.pushFrame(frameFromText(SPINNER), 0);
		d.pushFrame(frameFromText(IDLE), 100);
		expect(d.pushFrame(frameFromText(SPINNER), 400).state).toBe("working");
		expect(d.poll(5000).state).toBe("working");
	});

	it("reads a dialog as waiting and carries its question", () => {
		const d = new AgentStateDetector(claudeAdapter);
		d.pushFrame(frameFromText(TRUST), 0);
		const v = d.poll(claudeAdapter.settle.waiting);
		expect(v.state).toBe("waiting");
		expect(v.detail).toBe("Trust this folder?");
	});

	it("lets the newest change win between hooks and the screen", () => {
		const d = new AgentStateDetector(claudeAdapter);
		d.pushFrame(frameFromText(SPINNER), 0);
		d.pushSignal({ source: "hook", kind: "needs-input", at: 500, detail: "Allow Bash?" });
		expect(d.current().state).toBe("waiting");
		// The same spinner frame repeating is not a change: the hook stands.
		expect(d.pushFrame(frameFromText(SPINNER), 900).state).toBe("waiting");
		// Hook says the tool ran (user answered): working again.
		expect(d.pushSignal({ source: "hook", kind: "tool-end", at: 1500, detail: null }).state).toBe("working");
		expect(d.pushSignal({ source: "hook", kind: "turn-end", at: 3000, detail: null }).state).toBe("done");
	});

	it("ends on the process exit code", () => {
		const d = new AgentStateDetector(claudeAdapter);
		d.pushFrame(frameFromText(SPINNER), 0);
		expect(d.pushExit(2, 100).state).toBe("failed");
	});
});

describe("resolveAdapter", () => {
	it("matches the binary in command position only", () => {
		expect(resolveAdapter("claude --resume").id).toBe("claude");
		expect(resolveAdapter("/usr/local/bin/claude").id).toBe("claude");
		expect(resolveAdapter("claude-helper").id).toBe("generic");
		expect(resolveAdapter("npm run claude").id).toBe("generic");
		expect(resolveAdapter(null, "Claude Code").id).toBe("claude");
	});
});
