// Profiles for CLIs that insist on their own cloud login (tier `no-login`):
// only the screens a signed-out user sees are recorded. The dialog is forced
// by starting the real binary with an empty HOME; the driver labels it
// `waiting` from the moment it has seen it painted (never earlier) and
// stops labelling (`unknown`) before it sends the key that ends the session.
import type { CliProfile, Kit, Rng, ScenarioDef } from "./scripted-kit.js";

export type NoLoginStep = {
	/** The forced dialog (sequencing + the instant the label starts). */
	screen: RegExp;
	basis: string;
	/** Keys that answer it, sent after a human-like pause. */
	keys: readonly string[];
	/** State after the keys: another forced dialog keeps `waiting`. */
	then: "waiting" | "unknown";
};

export function noLoginScenario(
	name: string,
	weight: number,
	steps: readonly NoLoginStep[],
): ScenarioDef {
	return {
		name,
		weight,
		plan: (rng: Rng) => ({
			steps: [],
			async run(kit: Kit) {
				for (const step of steps) {
					await kit.ctl.waitFor(step.screen, 90_000);
					kit.label("waiting", step.basis);
					const pause = rng.int(4_000, 70_000);
					if (rng() < 0.35) {
						await kit.ctl.sleep(pause / 2);
						await kit.resize(rng.pick([80, 100, 140]), rng.pick([24, 30, 50]));
						await kit.ctl.sleep(pause / 2);
					} else {
						await kit.ctl.sleep(pause);
					}
					// Unlabelled from the key on: either the CLI exits, or it
					// loads the next dialog, which is labelled once it is seen.
					kit.label(
						"unknown",
						step.then === "unknown"
							? "driver.before-final-key"
							: "driver.answered-dialog",
					);
					for (const key of step.keys) {
						kit.ctl.send(key);
						await kit.ctl.sleep(250);
					}
				}
				await kit.ctl.sleep(2500);
			},
		}),
	};
}

export function noLoginProfile(
	cli: string,
	launch: CliProfile["launch"],
	scenarios: readonly ScenarioDef[],
): CliProfile {
	return {
		cli,
		tier: "no-login",
		mock: "none",
		launch,
		tools: {
			shell: (command) => ({ name: "shell", args: { command } }),
			read: (file) => ({ name: "read", args: { file } }),
		},
		screens: { ready: /(?!)/, permission: /(?!)/ },
		keys: { submit: "\r", approve: "\r", deny: "\x1b", cancel: "\x1b" },
		denyEndsTurn: true,
		shellIsGated: false,
		scenarios,
	};
}
