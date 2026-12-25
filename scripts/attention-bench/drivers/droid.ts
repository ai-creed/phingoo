// Factory droid (`@factory/cli`) needs a Factory login: tier no-login.
// Signed out it shows "Please login with your Factory account to continue."
// with a three-item menu (Login / custom deployment / Exit).
import path from "node:path";
import { noLoginProfile, noLoginScenario } from "./no-login-kit.js";
import { isMain, runProfileCli } from "./scripted-kit.js";

const LOGIN = /Please login with your Factory account/;

export const droidProfile = noLoginProfile(
	"droid",
	(ctx) => ({
		command: path.join(ctx.installDir, "node_modules/.bin/droid"),
		args: [],
		env: {
			XDG_CONFIG_HOME: path.join(ctx.homeDir, ".config"),
			XDG_DATA_HOME: path.join(ctx.homeDir, ".local/share"),
			XDG_CACHE_HOME: path.join(ctx.homeDir, ".cache"),
		},
		unsetEnv: ["FACTORY_API_KEY"],
	}),
	[
		noLoginScenario("login-menu-exit", 3, [
			{
				screen: LOGIN,
				basis: "driver.forced-login-dialog",
				keys: ["\x1b[B", "\x1b[B", "\r"],
				then: "unknown",
			},
		]),
		// Choosing Login cannot reach the auth host here; what the CLI shows
		// then ("Authentication failed … Press Enter to try again") is left
		// unlabelled.
		noLoginScenario("login-menu-login", 1, [
			{
				screen: LOGIN,
				basis: "driver.forced-login-dialog",
				keys: ["\r"],
				then: "unknown",
			},
		]),
	],
);

if (isMain(import.meta.url)) void runProfileCli(droidProfile);
