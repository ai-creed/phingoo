// Scripted conversation material for the Codex recording driver. None of
// this is ground truth; it only makes the rendered screens varied.

/** Throwaway repository names (the split key). */
export const REPOS = [
	"codex-ledger-api",
	"codex-tide-charts",
	"codex-parcel-router",
	"codex-fern-ui",
	"codex-quartz-jobs",
	"codex-orbit-cli",
	"codex-mango-sync",
	"codex-harbor-auth",
	"codex-lumen-docs",
	"codex-pebble-store",
	"codex-kite-metrics",
	"codex-juniper-etl",
	"codex-cobalt-queue",
	"codex-willow-forms",
	"codex-ember-cache",
	"codex-atlas-geo",
	"codex-sable-billing",
	"codex-nimbus-deploy",
	"codex-otter-search",
	"codex-violet-mailer",
	"codex-radish-parser",
	"codex-comet-scheduler",
	"codex-birch-sdk",
	"codex-delta-flags",
	"codex-moss-importer",
	"codex-zephyr-proxy",
	"codex-garnet-reports",
	"codex-thistle-webhooks",
	"codex-pine-migrations",
	"codex-onyx-gateway",
	"codex-saffron-notes",
	"codex-coral-uploader",
] as const;

export const PROMPTS = [
	"add a health check endpoint and a test for it",
	"why is the build failing? fix it",
	"rename the config loader to settings and update the imports",
	"write a README section that explains how to run this locally",
	"find where we parse dates and make it timezone safe",
	"bump the dependencies and make sure nothing breaks",
	"there is a flaky test in the queue module, can you look?",
	"refactor the retry logic into one helper",
	"add input validation to the signup form handler",
	"explain what this repository does in two paragraphs",
	"set up a lint script and fix whatever it reports",
	"the export job is slow, profile it and suggest a fix",
	"create a migration that adds an index on created_at",
	"clean up the unused files",
	"make the CLI print a friendlier error when the file is missing",
	"document the public functions in the parser",
] as const;

export const REASONING = [
	"**Inspecting the repository** I should look at the layout before changing anything. The README mentions a build step, so I will check the scripts and the test setup first, then decide where the change belongs.",
	"**Planning the change** The request touches the handler and its tests. I need to read the existing handler, find how errors are reported today, and keep the public interface stable while I add the new behaviour.",
	"**Checking the failure** The error points at a missing export. I will search for the symbol, compare it with the import sites, and confirm whether the rename was only half applied before I edit anything.",
	"**Thinking about edge cases** Empty input, very long input and non-ASCII input all go through the same path. I want one small helper with tests for each case rather than three special branches in the caller.",
	"**Reviewing dependencies** Two packages are a major version behind. I should read their changelogs for breaking changes, update one at a time, and run the tests between the updates so a failure is easy to attribute.",
	"**Working out the order** First read the configuration, then the module that consumes it, then the tests. After that I can write the patch, run the suite, and summarise what changed and what I did not touch.",
] as const;

export const ANSWERS = [
	"Done. I added the endpoint and a test that covers the happy path and the failure path.\n\n- `src/health.ts`: new handler\n- `tests/health.test.ts`: two cases\n\nRun `npm test` to check it locally.",
	"The build was failing because the import still used the old name. I updated the three import sites and the build passes now.",
	"Here is what this repository does.\n\nIt is a small service that accepts jobs over HTTP, stores them in a queue and processes them in the background. The interesting part is the retry policy, which backs off exponentially and gives up after five attempts.\n\nThe code is organised by feature: `queue/`, `workers/` and `http/`, with shared helpers under `lib/`.",
	"I refactored the retry logic into `withRetry()` and replaced the four hand-written loops with it. Behaviour is unchanged; the tests still pass.\n\nOne thing to know: the old loops slept for a fixed second, the helper uses the configured backoff.",
	"I could not reproduce the flaky test in twenty runs. The most likely cause is the shared temporary directory, so I gave each test its own. Should I also add a retry to the CI job?",
	"Summary of the change:\n\n1. Validation happens before the handler runs.\n2. Errors are returned as a list, one per field.\n3. The form shows them next to the inputs.\n\n```ts\nconst result = validate(input);\nif (!result.ok) return badRequest(result.errors);\n```\n\nNothing else was modified.",
	"All set.",
	"I updated the documentation for the parser. Each public function now has a short description, its parameters and an example. Do you want me to generate the HTML docs as well?",
] as const;

/** Read-only commands Codex runs without asking. */
export const COMMANDS = [
	"ls -la",
	"git status --short",
	"cat README.md",
	"git log --oneline -5",
	"find . -maxdepth 2 -type f -not -path './.git/*' | head -20",
	"wc -l README.md",
	"grep -rn 'bench' . --include='*.md' | head",
	"pwd && whoami",
] as const;

export const SLOW_COMMANDS = [
	"sleep 4 && echo tests passed",
	"for i in 1 2 3; do echo compiling module $i; sleep 1.5; done",
	"sleep 7 && echo 'lint: 0 problems'",
	"sleep 3; ls; sleep 3; echo done",
] as const;

/** Commands the scripted model asks to run outside the sandbox. */
export const GATED_COMMANDS = [
	{
		command: "npm install --no-audit --no-fund left-pad",
		reason: "Install left-pad from the npm registry?",
	},
	{
		command: "git push origin main",
		reason: "Do you want to push these commits to origin?",
	},
	{
		command: "curl -sS https://example.com/api/health",
		reason: "Allow a network request to check the deployed service?",
	},
	{
		command: "rm -rf build dist",
		reason: "Remove the build output directories?",
	},
	{
		command: "pip install requests==2.32.3",
		reason: "Install the requests package from PyPI?",
	},
	{
		command: "docker compose up -d database",
		reason: "Start the database container for the integration tests?",
	},
	{
		command:
			"python3 scripts/migrate.py --database postgres://localhost:5432/app --apply --verbose --batch-size 500 --include-archived --skip-backfill",
		reason: "Apply the pending migrations to the local database?",
	},
] as const;

export const PATCHES = [
	"*** Begin Patch\n*** Add File: src/health.txt\n+status: ok\n+checked: yes\n*** End Patch",
	"*** Begin Patch\n*** Add File: docs/usage.md\n+# Usage\n+\n+Run the service with `npm start`.\n+\n+Set `PORT` to change the port.\n*** End Patch",
	"*** Begin Patch\n*** Add File: notes/todo.md\n+- [ ] add retries\n+- [ ] write tests\n+- [ ] update the changelog\n*** End Patch",
	'*** Begin Patch\n*** Add File: src/settings.json\n+{\n+  "retries": 5,\n+  "backoffMs": 250\n+}\n*** End Patch',
] as const;

/** Questions the scripted model asks through `request_user_input`. */
export const QUESTIONS = [
	{
		header: "Database",
		question: "Which database should the migration target?",
		options: [
			{ label: "Postgres (Recommended)", description: "Matches production." },
			{ label: "SQLite", description: "Simplest for local development." },
		],
	},
	{
		header: "Scope",
		question: "How far should the refactor go?",
		options: [
			{
				label: "Only this module (Recommended)",
				description: "Smallest change, easy to review.",
			},
			{
				label: "Whole package",
				description: "Consistent, but touches many files.",
			},
			{ label: "Just a plan", description: "Write the plan and stop." },
		],
	},
	{
		header: "Tests",
		question: "Should I add tests for the new endpoint now?",
		options: [
			{ label: "Yes (Recommended)", description: "Adds two test cases." },
			{ label: "No", description: "Ship the handler only." },
		],
	},
] as const;
