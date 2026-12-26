// Antigravity CLI (`agy`, a single self-updating binary from
// antigravity.google) needs a Google sign-in: tier no-login.
// Signed out it opens (alternate screen) on "Welcome to the Antigravity CLI.
// You are currently not signed in." with a two-item "Select login method:"
// menu (Continue with Google / Use enterprise SSO). Enter on the first item
// shows the OAuth link and an "authorization code..." field; the second
// asks for a Workforce Identity Federation URL. Esc goes back to the menu,
// Ctrl+C twice exits with code 0. No folder-trust dialog comes first.
//
// agy reports its state over OSC 7501 only to a terminal that answers its
// `OSC 7501 ; ?` check, or when `AGY_CLI_OSC7501=on` is set. The recorder
// answers no queries, so the `-osc` scenarios set the variable (what a
// terminal that implements the protocol would get) and the others record
// the default: no reports, screen only.
import path from "node:path";
import {
	type NoLoginStep,
	noLoginProfile,
	noLoginScenario,
} from "./no-login-kit.js";
import { isMain, runProfileCli } from "./scripted-kit.js";

const MENU = /Select login method:/;
const AUTH_CODE = /paste the authorization code below/;
const SSO = /Workforce Identity Federation URL/;

const CTRL_C_TWICE = ["\x03", "\x03"] as const;

const menuThenExit: NoLoginStep = {
	screen: MENU,
	basis: "driver.forced-login-dialog",
	keys: CTRL_C_TWICE,
	then: "unknown",
};

const SCENARIOS: readonly {
	name: string;
	weight: number;
	steps: NoLoginStep[];
}[] = [
	{ name: "login-menu-exit", weight: 2, steps: [menuThenExit] },
	{
		name: "login-google-back",
		weight: 2,
		steps: [
			{
				screen: MENU,
				basis: "driver.forced-login-dialog",
				keys: ["\r"],
				then: "waiting",
			},
			{
				screen: AUTH_CODE,
				basis: "driver.forced-auth-code-prompt",
				keys: ["\x1b"],
				then: "waiting",
			},
			menuThenExit,
		],
	},
	{
		name: "login-sso-back",
		weight: 1,
		steps: [
			{
				screen: MENU,
				basis: "driver.forced-login-dialog",
				keys: ["\x1b[B", "\r"],
				then: "waiting",
			},
			{
				screen: SSO,
				basis: "driver.forced-sso-url-prompt",
				keys: ["\x1b"],
				then: "waiting",
			},
			menuThenExit,
		],
	},
];

export const antigravityProfile = noLoginProfile(
	"antigravity",
	(ctx) => {
		// `unsetEnv` is applied last (`env -u`), so the variable may only be
		// listed there when this scenario does not set it.
		const osc = ctx.scenario.endsWith("-osc");
		return {
			command: path.join(ctx.installDir, "agy"),
			args: [],
			env: {
				XDG_CONFIG_HOME: path.join(ctx.homeDir, ".config"),
				XDG_DATA_HOME: path.join(ctx.homeDir, ".local/share"),
				XDG_CACHE_HOME: path.join(ctx.homeDir, ".cache"),
				// The recorded version must stay the installed one.
				AGY_CLI_DISABLE_AUTO_UPDATE: "1",
				...(osc ? { AGY_CLI_OSC7501: "on" } : {}),
			},
			unsetEnv: [
				"GEMINI_API_KEY",
				"GOOGLE_API_KEY",
				"GOOGLE_APPLICATION_CREDENTIALS",
				"AGY_CLI_OSC7501_MESSAGES",
				...(osc ? [] : ["AGY_CLI_OSC7501"]),
			],
		};
	},
	SCENARIOS.flatMap((s) => [
		noLoginScenario(s.name, s.weight, s.steps),
		noLoginScenario(`${s.name}-osc`, s.weight, s.steps),
	]),
);

if (isMain(import.meta.url)) void runProfileCli(antigravityProfile);
