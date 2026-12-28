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
		["Done. The field says “I need your approval.” now."],
		["Done. The dialog now says 'Which database?' on start."],
		["Done. The prompt is now:\n\n```\nWhich database should I use?\n```"],
		["Done. The prompt is now:\n\n~~~text\nPlease provide a token.\n~~~"],
		["Done.\n\n> Which database should the migration target?"],
		["Done. The button reads `I need your approval` when empty."],
		["Done. The label is ``a ` b. I need your approval.`` now."],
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

	// Completed work followed by something that may still need the user.
	it.each([
		"The schema is done. To continue, I need the API key.",
		"The schema is done, but I need the API key.",
		"The schema is done. However, I need the production credentials.",
		"The refactor is done. I need permission to delete the old table.",
		"Fixed the client. Before the deploy, I will need a signing key.",
		"Fixed the client, although I still need access to the bucket.",
		"Added the job. What remains needs a service account.",
		"The schema is done. Deployment is blocked on the missing API key.",
		"The refactor is done. I'm waiting on the API key.",
		"Fixed the parser. The release is on hold for the license file.",
		"Fixed the parser. The last step is stuck behind a locked branch.",
		"Added the job. The rollout waits on the ops team.",
		"The refactor is done. Approval needed for the deletion.",
		"Fixed the client. Confirmation required before the rollout.",
		"Added the migration. The drop is pending sign-off.",
		"Added the migration. Running it requires a go-ahead.",
		"The reader is finished. The rest depends on your decision about retries.",
		"Fixed the client. The timeout value is your choice.",
		"Added the flag. The default is yours to pick.",
		"Added the flag. It is up to you whether it ships.",
		"The spec is written and committed. Please review it and let me know if you want any changes before we start the implementation plan.",
		"I've written the plan. Let me know if you approve.",
		"I've drafted the spec. Take a look and confirm the scope.",
		"I've drafted the spec. Have a look at it before anything else happens.",
		"All tests pass. I won't push until you say so.",
		"Added the branch. I will not merge until you have looked.",
		"Fixed it. Nothing ships until you sign off.",
		"Fixed it. I am leaving the tag for when you are happy.",
		"I've added the logging. Please reproduce the crash and send me the log.",
		"Added the probe. Run it once on your machine and paste the output.",
		"Added the probe. Restart the app, then send what it prints.",
		"Fixed the hook. You will have to rotate the token yourself.",
		"Updated the script. The secret is still missing from the vault.",
		"Updated the script. I could use a second opinion on the naming.",
		"Fixed the typo. Added a stub pending the real endpoint.",
		"Listed the options. A decision on storage is the next thing.",
		"Added the guard. Standing by.",
		"Added the guard. Say the word.",
		"Added the guard. Thoughts welcome.",
		"Added the guard. The key is all that stands in the way.",
		"Added the guard. I stopped before the destructive step.",
		"Added the guard. I did not delete anything yet.",
		"Added the guard. I have not pushed the branch.",
		"Added the guard. Two call sites remain.",
		"Added the guard. The tag is left for later.",
		"Added the guard. I have no access to the cluster.",
		"Added the guard. The signing certificate expired.",
		"Added the guard. The config lacks a port.",
		"Added the guard. The last switch has to be flipped by hand.",
		"Added the guard. An admin has to enable it.",
		"Added the guard. Ping me after the deploy.",
		"Added the guard. Happy to merge once CI is green.",
		"Added the guard. I am unsure which port is right.",
		"Added the guard. I assumed UTC; correct me if not.",
		"Added the guard. The only open item is the region.",
	])("is not ready while something may still ask or block: %s", (t) =>
		expect(intent(t)).not.toBe("ready"),
	);

	it.each([
		"The schema is done. To continue, I need the API key.",
		"The schema is done, but I need the API key.",
		"The schema is done. However, I need the production credentials.",
		"The refactor is done. I need permission to delete the old table.",
		"The refactor is done. I'm waiting on the API key.",
		"I've written the plan. Let me know if you approve.",
		"All tests pass. I won't push until you say so.",
	])("waits on the agent's own blocker: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	// A question that further paragraphs push out of the last two.
	it.each([
		paragraphs(
			"I finished the reader.",
			"Which store should I use?",
			"Option A: SQLite, simple and local.",
			"Option B: Postgres, better for sharing.",
		),
		paragraphs(
			"Fixed the loader.",
			"Should I drop the old format?",
			"Keeping it costs a second parser.",
			"Dropping it breaks old files.",
		),
		paragraphs(
			"Added the cache.",
			"Do you want it on by default?",
			"On: faster starts.",
			"Off: no stale data.",
		),
		paragraphs(
			"## Which region should the deploy use?",
			"The first is close to the users.",
			"The second is cheaper.",
			"The rest is done.",
		),
		paragraphs(
			"**Keep the old flag?**",
			"It is still read in one place.",
			"All tests pass.",
		),
		paragraphs(
			"Do you remember the flaky test?",
			"Its cause was a shared temp folder.",
			"I fixed it and all tests pass.",
		),
		paragraphs("Is the table still used?", "Notes follow.", "All done."),
	])("is not ready after an earlier open question: %s", (t) =>
		expect(intent(t)).not.toBe("ready"),
	);

	it.each([
		"All tests pass. Would you like to commit these changes?",
		"Migration complete. Would you like to review the diff?",
		"Migration complete. Do you want a summary of the changes?",
		"All tasks are complete. What would you like to do next?",
		"Done. Do you need anything else?",
		"Fixed the parser. Would you like to see the tests?",
		"Added the reader. Do you want to open a PR?",
		"Added the reader. Would you like a walkthrough of the code?",
		"All checks pass. What should I do next?",
		"Implemented the flag. What's next?",
		"Refactor complete. Can I help with anything else, or is that all?",
		"Done. Is there anything else?",
		"All tests pass. Let me know what you'd like to tackle next.",
		"Fixed the bug. Let me know whether you want any tweaks.",
		"Fixed the bug. Let me know how it looks.",
		"Added the hook. Let me know what you think.",
		"Added the hook. Let me know if you have any questions.",
		"Added the hook. Let me know if you'd like a different name.",
		"Added the hook. Happy to adjust the wording.",
		"Added the hook. I can also write docs if you want.",
		"Fixed the bug. Let me know how this looks.",
		"Fixed the bug. Let me know how that works.",
		"Fixed the bug. Let me know how they look.",
		"Fixed the bug. Let me know if that works.",
		"Fixed the bug. Please let me know if you spot any issues.",
		"Fixed the bug. If you want a benchmark, I can add one.",
		"Fixed the bug. Let me know if anything looks off.",
		"Fixed the bug. Feel free to ask if you have any questions.",
		"The bug is fixed. The app no longer needs your approval for reads.",
		"Done. No approval is needed.",
		"Done. You don't need to do anything else.",
		"Done. Nothing is blocking the release.",
	])("stays ready past an optional remark or a need denied: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	// The words of a wait, told about the product or the past.
	it.each([
		"Added the badge. It shows when an agent is waiting for your input. All tests pass.",
		"Added the badge. It shows when an agent is blocked on your input. All tests pass.",
		"Added the banner. The screen now asks you to pick a folder. All tests pass.",
		"Fixed the form. The dialog says you need a longer password. All tests pass.",
		"Fixed the login form. It now says please provide a valid email.",
		"Added the hint. The footer shows that the agent needs your input.",
		"Added the column. Tasks blocked by your filter are grey.",
		"Added the state. The row turns amber once it is waiting for your approval.",
		"Added the label. Each card says when I need your approval.",
		"Added three states: working, waiting for your input, finished.",
		"Waiting for your input is now its own state. All tests pass.",
		"Added the tooltip. Blocked by your filter, tasks turn grey.",
		"Added the footer. I'm waiting for the build to finish.",
		"While waiting for your reply, I fixed the linter. All tests pass.",
		"I was blocked by a stale lock, but I removed it. All tests pass.",
		"The job was waiting on a dead socket. Fixed and all tests pass.",
		"I needed to update the mock. All tests pass.",
		"Added a confirm step to the delete button. All tests pass.",
		"Fixed the crash from a missing null check. All tests pass.",
	])("abstains on a description that sounds like a wait: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"All tests pass. Would you like any changes?",
		"All tests pass. Do you want any changes?",
		"All tests pass. Do you have any feedback?",
		"All tests pass. Do you need help with something else?",
		"All tests pass. Do you have any other questions?",
		"All tests pass. Do you want any tweaks?",
		"All tests pass. Do you need any help?",
		"All tests pass. Is there anything else you'd like me to do?",
	])("takes a plain offer or courtesy as optional: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	it.each([
		"All tests pass. What do you think?",
		"All tests pass. Are you happy with the wording?",
		"All tests pass. Do you want more detail?",
		"All tests pass. Do you want the docs updated too?",
		"All tests pass. Do you have any preference for the region?",
		"All tests pass. Do you want any changes before I merge?",
		"All tests pass. Would you like to review the diff before I merge?",
		"All tests pass. Want me to fix the remaining warnings?",
		"All tests pass. Do you want me to keep the old flag?",
	])("abstains between a courtesy and a decision: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"All tests pass. Do you want tabs or spaces?",
		"All tests pass. Where do you want the file?",
		"All tests pass. Do you have the staging key?",
		"All tests pass. Could you share the token?",
		"All tests pass. How should the old rows be handled?",
		"All tests pass. Which of these do you want me to use?",
	])("waits on a named choice or missing input after a completion: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	// A harmless clause must not clear the clause beside it.
	it.each([
		"Fixed the client. The server log shows a missing API key; please add it to the vault.",
		"The code is done. The CLI prompts for a login, and you need to complete it.",
		"The code is done. The audit shows two deletes that need your approval.",
		"The code is done. The log shows an expired token; it has to be renewed.",
		"The code is done. The report lists one leftover, and it needs your eyes.",
		"The code is done. The check prints a warning until an admin grants access.",
		"Done. Let me know if you want changes; the deploy still needs a key.",
		"Done. Nothing is blocking the build, the deploy needs a key.",
		"Done. You don't need to rebuild, just restart the app.",
	])("judges every clause of a sentence: %s", (t) =>
		expect(intent(t)).not.toBe("ready"),
	);

	it.each([
		"The code is done. The deploy was blocked by a missing API key.",
		"The code is done. The push was blocked by branch protection.",
		"The code is done. I was waiting on the API key.",
		"While waiting for your decision on the region, I added the retry logic. All tests pass.",
		"The code is done. The release was held by the license check.",
		"The code is done. I had to stop at the login page.",
		"The code is done. We were stuck on the vendor's reply.",
		"While I waited for your answer on the name, I fixed the linter. All tests pass.",
	])("abstains on a past blocker that nothing resolves: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		"Fixed the cache. Let me know if you want to keep the old API or drop it.",
		"Fixed the cache. If you want the drop to run, tell me which table to start with.",
		"Fixed the cache. Nothing is pending except your approval.",
		"Fixed the cache. Let me know if you'd like tabs or spaces.",
		"Fixed the cache. If you'd like a release, tell me which version to use.",
		"Fixed the cache. Nothing is blocking the release apart from the signing key.",
		"Fixed the cache. No changes are needed other than the sign-off.",
		"Fixed the cache. You don't need to do anything but add the key.",
		"Fixed the cache. The key is gone, but let me know if you want changes.",
		"Fixed everything except the tests that need credentials.",
	])("an alternative or exception ends an exemption: %s", (t) =>
		expect(intent(t)).not.toBe("ready"),
	);

	it.each([
		"Let me know whether you want the cache on or off by default.",
		"Let me know whether you want SQLite or Postgres.",
		"Fixed the cache. Let me know whether you want it in English or German.",
	])("waits on a choice put as a statement: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	it.each([
		"Fixed. The app needs your approval only for writes now. All tests pass.",
		"Done. Would you like to deploy it?",
		"Done. Want me to commit, or wait?",
		"Added the retry. Do you want to keep the old helper?",
		"Fixed it. Users who wait for your sync will see it sooner.",
		"Fixed the bug. Let me know how the demo goes.",
		"Fixed the parser. Respond with an error when the id is unknown.",
		"If the upload fails, please send me the log.",
	])("does not nag when optionality is unclear: %s", (t) =>
		expect(intent(t)).not.toBe("waiting"),
	);

	it.each([
		"Done. The prompt is now:\n\n    Which database should I use?",
		"Done. The prompt is now:\n\n\tWhich database should I use?",
		"Done. The error reads:\n\n    I need your approval.\n    Please provide a token.",
		"Done. For example, the wizard asks: which database do you want?",
		"Done. E.g. which database do you want?",
		"Done. The wizard asks: should I overwrite the file?",
		"Done. For instance: do you want a backup?",
		paragraphs("Done. The wizard now asks:", "Which region do you want?"),
		"Done. The wizard now asks:\n- Which region do you want?\n- Which size do you want?",
		"Done. The wizard has new questions, for example:\n- Which region do you want?\n- Which size do you want?",
		paragraphs(
			"Done. The installer asks two things:",
			"- Which region do you want?",
			"- Which size do you want?",
		),
		paragraphs(
			"Done. The dialog prompts:",
			"Which region do you want? Which size do you want?",
		),
		paragraphs("Done. For example:", "Should I overwrite the file?"),
	])("ignores indented code and introduced examples: %s", (t) =>
		expect(intent(t)).toBe("ready"),
	);

	it.each([
		paragraphs("Done. As the spec says:", "Which region do you want?"),
		"Done. The checklist asks:\n- Which region do you want?",
		"Done. The plan says: which region do you want?",
		"Done. The wizard now asks which region do you want?",
		paragraphs("Done. The wizard now asks:", "Please provide a token."),
		"Done. The wizard asks: please provide a token.",
		"Done. The wizard asks: overwrite the file? Which region do you want?",
		paragraphs(
			"Done. For example:",
			"The wizard has two steps. Which one do you want to drop?",
		),
		"Done:\n- The wizard asks:\n  - Which region do you want?\n- Which store do you want?",
	])("abstains when an introduced question may be the agent's: %s", (t) =>
		expect(intent(t)).toBe("unknown"),
	);

	it.each([
		paragraphs(
			"Done. The wizard now asks:\n- Which region?\n- Which size?",
			"Which store do you want?",
		),
		paragraphs(
			"Done. The wizard now asks:",
			"Which region?",
			"Which store do you want?",
		),
		paragraphs(
			"Done. The wizard now asks:",
			"Which region? I need your answer before I can deploy.",
		),
		paragraphs("One question is left:", "Which store do you want?"),
	])("an introduction covers no more than what it opens: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

	it.each([
		"- The reader is done.\n\n    Which store should it use?",
		"Done. Which store should I use, e.g. SQLite?",
		"Which store, for example SQLite, do you want?",
	])("still asks inside a list or beside an example: %s", (t) =>
		expect(intent(t)).toBe("waiting"),
	);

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
		["words", "", "the fix is done and it was not the one ", ""],
		["spaces", "Done.", " ", "x"],
		["dots", "Done ", ".", "x"],
		["unbroken", "Done ", "a", ""],
		["quotes", "Done ", "“\"'([`", ""],
		["ticks", "Done ", "` `` ", ""],
		["lines", "", "- Fixed it\n> no\n\n", ""],
		["questions", "", "Why? Because. ", ""],
		["waiting", "", "I am waiting ", ""],
		["concerns", "", "it was needed and you said so, ", ""],
		["clauses", "Fixed ", ", but", ""],
		["indented", "", "\n\n    code?", ""],
	])(
		"stays linear up to a 1 MB reply: %s",
		(_name, head, unit, tail) => {
			const time = (size: number) => {
				const text = head + unit.repeat(size / unit.length) + tail;
				const run = () => {
					const started = performance.now();
					classifyReply(text);
					return performance.now() - started;
				};
				return Math.min(run(), run());
			};
			// Four times the input: linear costs about 4 times as much, quadratic
			// 16. A ratio holds on a loaded machine where a fixed limit does not.
			const small = time(250_000);
			expect(time(1_000_000)).toBeLessThan(Math.max(small, 25) * 10);
		},
		60_000,
	);
});
