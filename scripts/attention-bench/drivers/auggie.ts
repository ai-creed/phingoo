// Auggie (`@augmentcode/auggie`) needs an Augment login: tier no-login.
// Signed out it shows a folder-trust dialog, then "Login to continue".
import path from "node:path";
import { noLoginProfile, noLoginScenario } from "./no-login-kit.js";
import { isMain, runProfileCli } from "./scripted-kit.js";

const TRUST = /Do you trust this folder\?/;
const LOGIN = /Login to continue/;

export const auggieProfile = noLoginProfile(
	"auggie",
	(ctx) => ({
		command: path.join(ctx.installDir, "node_modules/.bin/auggie"),
		args: [],
		env: {
			XDG_CONFIG_HOME: path.join(ctx.homeDir, ".config"),
			XDG_DATA_HOME: path.join(ctx.homeDir, ".local/share"),
			XDG_CACHE_HOME: path.join(ctx.homeDir, ".cache"),
		},
		unsetEnv: ["AUGMENT_SESSION_AUTH", "AUGMENT_API_TOKEN"],
	}),
	[
		noLoginScenario("trust-then-login", 3, [
			// "→ Cancel / Trust and continue": down + enter trusts.
			{
				screen: TRUST,
				basis: "driver.forced-trust-dialog",
				keys: ["\x1b[B", "\r"],
				then: "waiting",
			},
			{
				screen: LOGIN,
				basis: "driver.forced-login-dialog",
				keys: ["\x1b"],
				then: "unknown",
			},
		]),
		noLoginScenario("trust-cancel", 1, [
			{
				screen: TRUST,
				basis: "driver.forced-trust-dialog",
				keys: ["\r"],
				then: "unknown",
			},
		]),
	],
);

if (isMain(import.meta.url)) void runProfileCli(auggieProfile);
