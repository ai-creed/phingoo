import { describe, expect, it } from "vitest";
import {
	AgentStateDetector,
	frameFromText,
	resolveAdapter,
} from "../../../services/attention/detector";
import type { AgentAdapter } from "../../../services/attention/detector";

// A stand-in adapter: the fusion rules under test must not depend on any one
// CLI's screen rules. The first word of the screen is the reading.
const claudeAdapter: AgentAdapter = {
	id: "fake",
	label: "Fake",
	binaries: ["fake"],
	titlePattern: null,
	settle: { working: 0, waiting: 250, done: 900, failed: 500 },
	readScreen(frame) {
		const word = frame.lines.find((l) => l !== "")?.split(" ")[0];
		if (word === "SPIN")
			return { state: "working", rule: "fake.spin", detail: null };
		if (word === "IDLE")
			return { state: "done", rule: "fake.idle", detail: null };
		if (word === "ASK")
			return {
				state: "waiting",
				rule: "fake.ask",
				detail: "Trust this folder?",
			};
		return { state: "unknown", rule: "none", detail: null };
	},
};

const SPINNER = "SPIN";
const IDLE = "IDLE";
const TRUST = "ASK";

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
		d.pushSignal({
			source: "hook",
			kind: "needs-input",
			at: 500,
			detail: "Allow Bash?",
		});
		expect(d.current().state).toBe("waiting");
		// The same spinner frame repeating is not a change: the hook stands.
		expect(d.pushFrame(frameFromText(SPINNER), 900).state).toBe("waiting");
		// Hook says the tool ran (user answered): working again.
		expect(
			d.pushSignal({ source: "hook", kind: "tool-end", at: 1500, detail: null })
				.state,
		).toBe("working");
		expect(
			d.pushSignal({ source: "hook", kind: "turn-end", at: 3000, detail: null })
				.state,
		).toBe("done");
	});

	it("ignores a menu the user opened while the agent was idle, when the adapter asks", () => {
		const guarded = { ...claudeAdapter, waitingOnlyAfterWork: true };
		const d = new AgentStateDetector(guarded);
		d.pushFrame(frameFromText(IDLE), 0);
		expect(d.poll(5000).state).toBe("done");
		d.pushFrame(frameFromText(TRUST), 6000);
		expect(d.poll(9000).state).toBe("done");
		expect(d.nextDeadline()).toBeNull();
		// After real work, the same dialog is the agent's.
		d.pushFrame(frameFromText(SPINNER), 10000);
		d.pushFrame(frameFromText(TRUST), 11000);
		expect(d.poll(12000).state).toBe("waiting");
		// A startup dialog (from unknown) is believed.
		const fresh = new AgentStateDetector(guarded);
		fresh.pushFrame(frameFromText(TRUST), 0);
		expect(fresh.poll(1000).state).toBe("waiting");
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
