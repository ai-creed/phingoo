import { describe, expect, it } from "vitest";
import { parseResumeForm } from "../../../../services/attention/conversation/resume-form";

const ID = "0198c1d2-3e4f-7a5b-8c6d-9e0f1a2b3c4d";

describe("parseResumeForm", () => {
	it("parses recognized resume forms", () => {
		for (const c of [
			`claude --resume ${ID}`,
			`claude -r ${ID}`,
			`claude --resume=${ID}`,
			`claude --model opus --resume ${ID}`,
			`claude --resume ${ID} --dangerously-skip-permissions`,
			`  claude --resume ${ID.toUpperCase()}\n`,
		])
			expect(parseResumeForm(c), c).toEqual({
				provider: "claude",
				conversationId: ID,
			});
		for (const c of [
			`codex resume ${ID}`,
			`codex resume ${ID} --yolo`,
			`codex -m gpt resume ${ID}`,
		])
			expect(parseResumeForm(c), c).toEqual({
				provider: "codex",
				conversationId: ID,
			});
		for (const c of [
			"",
			"claude",
			"claude --resume",
			"claude --resume ../../x",
			`claude --resume ${ID} --fork-session`,
			`claude --resume ${ID} --continue`,
			`claude --resume ${ID} --resume ${ID}`,
			`claude --session-id ${ID}`,
			`claude --model --resume ${ID}`,
			`claude -p --resume ${ID}`,
			`claude --resume ${ID} and more`,
			"codex resume --last",
			"codex resume",
			`codex fork ${ID}`,
			`codex resume ${ID} ${ID}`,
			`codex exec resume ${ID}`,
			`echo claude --resume ${ID}`,
			`claude --resume ${ID}; ls`,
			`claude --resume ${ID}\nls`,
			`claude --resume "${ID}"`,
			`claude -r=${ID}`,
			`codex -m=gpt resume ${ID}`,
		])
			expect(parseResumeForm(c), c).toBeNull();
	});
});
