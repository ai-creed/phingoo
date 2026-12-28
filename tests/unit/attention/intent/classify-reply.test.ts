import { describe, expect, it } from "vitest";
import {
	classifyReply,
	INTENT_RULES_VERSION,
} from "../../../../services/attention/intent/classify-reply";

const intent = (text: string) => classifyReply(text).intent;
const paragraphs = (...parts: string[]) => parts.join("\n\n");

describe("classifyReply", () => {
	it.each([
		["Which database should the migration target?", "waiting"],
		["I need your approval before I can continue.", "waiting"],
		["Migration complete. Would you like me to commit?", "ready"],
		["Tests passed. Let me know if you want changes.", "ready"],
	])("spec table: %s", (t, expected) => expect(intent(t)).toBe(expected));

	it("asks for missing information", () => {
		expect(
			intent("Please provide the API base URL so I can finish the client."),
		).toBe("waiting");
	});

	it("a blocker beats a completed subtask", () => {
		expect(
			intent(
				"The schema is done. I'm blocked on your choice of region before I can deploy.",
			),
		).toBe("waiting");
	});

	it("a rhetorical question is not a wait", () => {
		expect(
			intent("Why did it fail? The cache was stale. Fixed and all tests pass."),
		).toBe("ready");
	});

	it.each([
		['Done. The dialog now says "Which database?"'],
		["Done. The dialog now says “Should I continue?”"],
		["Done. The dialog now says 'Which database?' on start."],
		["Done. The prompt is now:\n\n```\nWhich database should I use?\n```"],
		["Done. The prompt is now:\n\n~~~text\nPlease provide a token.\n~~~"],
		["Done.\n\n> Which database should the migration target?"],
		["Done. The button label is `Continue?` now."],
		["Done. The label is ``a ` b, continue?`` now."],
	])("quoted, fenced and example questions do not trigger: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	it("a closing question after 20,000 characters", () => {
		const filler = "The parser reads one token at a time. ".repeat(600);
		expect(filler.length).toBeGreaterThan(20_000);
		expect(intent(`${filler}\n\nWhich option do you prefer?`)).toBe("waiting");
	});

	it.each([
		"Would you like me to commit?",
		"All tests pass. Should I merge it?",
		"The parser reads one token at a time.",
		"The work is not finished yet.",
		"",
	])("abstains when the reply alone cannot decide: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"Quelle base de données dois-je utiliser ?",
		"どのデータベースを使いますか？",
		"Bạn muốn dùng cơ sở dữ liệu nào?",
		"Tôi đã sửa lỗi trong `session.ts`. All tests pass.",
		"Toi da sua xong loi trong session.ts, ban co muon commit khong?",
		"Toi da fix bug va update README, tat ca test deu pass.",
		"He terminado la migracion y todos los tests pasan.",
		"Ich habe die Datei geändert. Done.",
		"Ich habe den Fehler behoben und die Tests sind jetzt alle gruen. Done.",
		"Я исправил ошибку в session.ts. Done.",
	])("abstains on other languages: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		paragraphs(
			"There are two ways:\n1. Keep the table.\n2. Drop the table.",
			"Which one?",
		),
		"Let me know which option you prefer.",
		"Let me know how you'd like to proceed.",
		"I'll wait for your confirmation before touching the schema.",
		"Do you want me to proceed?",
		"Should I continue?",
		"I updated the reader. Should we drop the old table?",
		"Done with the reader. Do you want Postgres or SQLite for the store?",
		"Which approach do you want?\n\n- Polling\n\n- Watching",
		"Can you confirm the target branch?",
		"The client is written (should the retries be capped, or do you want them unlimited?).",
		"Which region should the deploy use?\n\n```sh\ndeploy --region ???\n```",
		paragraphs(
			"The reader is done.",
			"Do you want the old table kept?",
			"Everything else is ready.",
		),
		"Once you approve the plan, I'll start on the reader.",
		"This needs your approval.",
		"Fixed the client. Tell me the region.",
		"Added the client. I need a token.",
		"The plan is written. Please review it before I start implementing.",
		"Added the plan. I'll start once you approve.",
		"Added the draft. Tell me when to continue.",
		"Added both variants. Reply with 1 or 2.",
		"The branch is ready. Confirm and I'll merge it.",
		"Fixed it. You need to log in before I can push.",
	])("waits on a required answer: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	it.each([
		"Done. Let me know if you want changes.",
		"Fixed the parser. If you'd like, I can also add a benchmark.",
		"I added the retry. Want me to open a PR?",
		"No further action needed.",
		"Everything is ready for review.",
		"- Added the reader.\n- Added tests.\n\nNext steps: wire it into the tracker.",
		"## What changed?\n\nThe reader now skips blank lines. All tests pass.",
		"**Why did it fail?**\n\nThe cache was stale. Fixed.",
		"## Summary\n\n| Case | Result |\n| --- | --- |\n| why? | ok |\n\nAll checks pass.",
		"I fixed the leak in services/attention/screen/frame.ts",
		"Done (want me to push?).",
		paragraphs(
			"Do you remember the flaky test?",
			"Its cause was a shared temp folder.",
			"I fixed it and all tests pass.",
		),
		"I was blocked by a stale lock, but I removed it. All tests pass.",
		"The bug is fixed. You don't need your approval step any more.",
		"Done. If you see it again, please send me the log.",
	])("is ready after completed work: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	it.each([
		"The reader is done. Do you want me to proceed with the tracker?",
		"Done, but the tests fail.",
		"Not done yet.",
		"Fixed the parser, but two tests are still failing.",
		"I added the reader. I couldn't run the e2e suite.",
		"I added the reader. Now let me run the tests.",
		"The reader is almost done.",
		"Once the build is finished, the app restarts.",
		"I wrote the plan. Let me know if it looks good and I'll start.",
		"Done. Your call on whether to merge.",
		"Done. The config is:\n\n```\nkey: value",
		"Fixed the parser. Does this look right?",
		"Let me know if you want changes.",
		"If you'd like, I can also add a benchmark.",
		"The value is updated on every tick.",
		"What changed?",
		"See services/attention/types.ts",
	])("abstains when unsure: %s", (t) => expect(intent(t)).toBe("unknown"));

	it("names rules without quoting the reply", () => {
		for (const text of [
			"Which zebra?",
			"Zebra fixed.",
			"I need your zebra approval.",
			"The zebra is here.",
		]) {
			expect(classifyReply(text).rule).toMatch(/^intent\.[a-z-]+$/);
			expect(classifyReply(text).rule).not.toContain("zebra");
		}
		expect(INTENT_RULES_VERSION).toBe(1);
	});

	it.each([
		["words", "the fix is done and it was not the one ".repeat(27_000)],
		["spaces", `Done.${" ".repeat(1_000_000)}x`],
		["dots", `Done ${".".repeat(1_000_000)}x`],
		["unbroken", `Done ${"a".repeat(1_000_000)}`],
		["quotes", `Done ${"“\"'([`".repeat(170_000)}`],
		["ticks", `Done ${"` `` ".repeat(200_000)}`],
		["lines", "- Fixed it\n> no\n\n".repeat(60_000)],
		["questions", "Why? Because. ".repeat(75_000)],
		["waiting", "I am waiting ".repeat(80_000)],
	])("stays fast on a 1 MB reply: %s", (_name, text) => {
		const started = performance.now();
		classifyReply(text);
		expect(performance.now() - started).toBeLessThan(900);
	});
});
