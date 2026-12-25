// Amp (`@sourcegraph/amp`) needs an ampcode.com login: tier no-login.
// Signed out it asks "Would you like to log in to Amp? [(y)es, (n)o]:".
import path from "node:path";
import { noLoginProfile, noLoginScenario } from "./no-login-kit.js";
import { isMain, runProfileCli } from "./scripted-kit.js";

const LOGIN = /Would you like to log in to Amp\?/;

export const ampProfile = noLoginProfile(
	"amp",
	(ctx) => ({
		command: path.join(ctx.installDir, "node_modules/.bin/amp"),
		args: [],
		env: {
			XDG_CONFIG_HOME: path.join(ctx.homeDir, ".config"),
			XDG_DATA_HOME: path.join(ctx.homeDir, ".local/share"),
			XDG_CACHE_HOME: path.join(ctx.homeDir, ".cache"),
		},
		unsetEnv: ["AMP_API_KEY"],
	}),
	[
		noLoginScenario("login-prompt-no", 3, [
			{
				screen: LOGIN,
				basis: "driver.forced-login-dialog",
				keys: ["n", "\r"],
				then: "unknown",
			},
		]),
		noLoginScenario("login-prompt-ctrl-c", 1, [
			{
				screen: LOGIN,
				basis: "driver.forced-login-dialog",
				keys: ["\x03"],
				then: "unknown",
			},
		]),
	],
);

if (isMain(import.meta.url)) void runProfileCli(ampProfile);
