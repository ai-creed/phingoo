import type { AttentionProvider } from "../types.js";
import type { ConversationRef } from "./resume-form.js";

/** One launch of an agent in one terminal. */
export type TerminalInstance = {
	workspaceId: string;
	worktreeId: string;
	terminalSessionId: string;
	provider: AttentionProvider;
	generation: number;
};

type Claim = { instance: TerminalInstance; ref: ConversationRef };

function sameInstance(a: TerminalInstance, b: TerminalInstance): boolean {
	return (
		a.workspaceId === b.workspaceId &&
		a.worktreeId === b.worktreeId &&
		a.terminalSessionId === b.terminalSessionId &&
		a.provider === b.provider &&
		a.generation === b.generation
	);
}

function sameRef(a: ConversationRef, b: ConversationRef): boolean {
	return a.provider === b.provider && a.conversationId === b.conversationId;
}

function keyOf(ref: ConversationRef): string {
	return `${ref.provider}:${ref.conversationId}`;
}

export class ConversationBindings {
	private readonly claims = new Map<string, Claim>();
	/** By conversation, when two terminals last stopped claiming it. */
	private readonly sharedUntil = new Map<string, number>();

	constructor(private readonly now: () => number) {}

	claim(i: TerminalInstance, ref: ConversationRef): { changed: boolean } {
		const held = this.claims.get(i.terminalSessionId);
		if (
			ref.provider !== i.provider ||
			(held && held.instance.generation > i.generation) ||
			(held && sameInstance(held.instance, i) && sameRef(held.ref, ref))
		) {
			return { changed: false };
		}
		if (held && !sameRef(held.ref, ref)) this.release(i.terminalSessionId);
		this.claims.set(i.terminalSessionId, {
			instance: { ...i },
			ref: { ...ref },
		});
		return { changed: true };
	}

	release(terminalSessionId: string): void {
		const held = this.claims.get(terminalSessionId);
		if (!held) return;
		if (this.claimants(held.ref).length > 1) {
			this.sharedUntil.set(keyOf(held.ref), this.now());
		}
		this.claims.delete(terminalSessionId);
	}

	/**
	 * When a turn of `ref` can begin that is its claimant's own, no earlier than
	 * `from`: one begun while two terminals claimed it may be either's.
	 */
	ownFrom(ref: ConversationRef, from: number): number {
		const until = this.sharedUntil.get(keyOf(ref));
		return until === undefined ? from : Math.max(from, until + 1);
	}

	resolve(
		i: TerminalInstance,
	):
		| { ok: true; ref: ConversationRef }
		| { ok: false; reason: "none" | "duplicate-claim" } {
		const held = this.claims.get(i.terminalSessionId);
		if (!held || !sameInstance(held.instance, i)) {
			return { ok: false, reason: "none" };
		}
		return this.claimants(held.ref).length > 1
			? { ok: false, reason: "duplicate-claim" }
			: { ok: true, ref: { ...held.ref } };
	}

	claimants(ref: ConversationRef): string[] {
		return [...this.claims]
			.filter(([, claim]) => sameRef(claim.ref, ref))
			.map(([terminalSessionId]) => terminalSessionId);
	}
}
