import { describe, expect, it } from "vitest";
import {
	ConversationBindings,
	type TerminalInstance,
} from "../../../../services/attention/conversation/bindings";
import type { ConversationRef } from "../../../../services/attention/conversation/resume-form";

const instance = (extra: Partial<TerminalInstance> = {}): TerminalInstance => ({
	workspaceId: "w1",
	worktreeId: "t1",
	terminalSessionId: "s1",
	provider: "claude",
	generation: 2,
	...extra,
});
const REF: ConversationRef = {
	provider: "claude",
	conversationId: "11111111-1111-4111-8111-111111111111",
};
const OTHER: ConversationRef = {
	provider: "claude",
	conversationId: "33333333-3333-4333-8333-333333333333",
};
const NONE = { ok: false, reason: "none" };

describe("ConversationBindings", () => {
	it("a claim resolves only for its own workspace, worktree, terminal, provider and generation", () => {
		const bindings = new ConversationBindings();
		expect(bindings.claim(instance(), REF)).toEqual({ changed: true });

		expect(bindings.resolve(instance())).toEqual({ ok: true, ref: REF });
		for (const other of [
			{ workspaceId: "w2" },
			{ worktreeId: "t2" },
			{ terminalSessionId: "s2" },
			{ provider: "codex" as const },
			{ generation: 3 },
			{ generation: 1 },
		])
			expect(bindings.resolve(instance(other))).toEqual(NONE);
	});

	it("reports a change only when the ref or instance differs", () => {
		const bindings = new ConversationBindings();
		bindings.claim(instance(), REF);

		expect(bindings.claim(instance(), REF)).toEqual({ changed: false });
		expect(bindings.claim(instance(), OTHER)).toEqual({ changed: true });
		expect(bindings.resolve(instance())).toEqual({ ok: true, ref: OTHER });
		expect(bindings.claimants(REF)).toEqual([]);
	});

	it("a newer generation replaces the older claim and not the reverse", () => {
		const bindings = new ConversationBindings();
		bindings.claim(instance(), REF);
		const newer = instance({ generation: 3 });

		expect(bindings.claim(newer, OTHER)).toEqual({ changed: true });
		expect(bindings.claim(instance(), REF)).toEqual({ changed: false });
		expect(bindings.resolve(newer)).toEqual({ ok: true, ref: OTHER });
		expect(bindings.resolve(instance())).toEqual(NONE);
	});

	it("release removes whatever the terminal held", () => {
		const bindings = new ConversationBindings();
		bindings.claim(instance(), REF);
		bindings.release("s1");

		expect(bindings.resolve(instance())).toEqual(NONE);
		expect(bindings.claimants(REF)).toEqual([]);
	});

	it("a duplicate claim makes both abstain", () => {
		const bindings = new ConversationBindings();
		const second = instance({ terminalSessionId: "s2", worktreeId: "t2" });
		bindings.claim(instance(), REF);
		bindings.claim(second, REF);
		const duplicate = { ok: false, reason: "duplicate-claim" };

		expect(bindings.resolve(instance())).toEqual(duplicate);
		expect(bindings.resolve(second)).toEqual(duplicate);
		expect(bindings.claimants(REF)).toEqual(["s1", "s2"]);

		bindings.release("s1");
		expect(bindings.resolve(second)).toEqual({ ok: true, ref: REF });
	});

	it("the same id under two providers is not a duplicate", () => {
		const bindings = new ConversationBindings();
		const codex = instance({ terminalSessionId: "s2", provider: "codex" });
		const ref: ConversationRef = { ...REF, provider: "codex" };
		bindings.claim(instance(), REF);
		bindings.claim(codex, ref);

		expect(bindings.resolve(instance())).toEqual({ ok: true, ref: REF });
		expect(bindings.resolve(codex)).toEqual({ ok: true, ref });
	});

	it("ignores a claim for another provider than the terminal runs", () => {
		const bindings = new ConversationBindings();

		expect(bindings.claim(instance(), { ...REF, provider: "codex" })).toEqual({
			changed: false,
		});
		expect(bindings.resolve(instance())).toEqual(NONE);
	});
});
