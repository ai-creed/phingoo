// Cursor CLI (`agent` / `cursor-agent`, installed from cursor.com/install)
// needs a Cursor login: tier no-login.
// Signed out it paints a centred splash, "Cursor Agent / v<version> / Press
// any key to log in...". Ctrl+C there exits with code 0. Any other key
// starts the browser login: "Signing in", the cursor.com/loginDeepControl
// link and "Press q to show a QR code". The CLI then polls its API host
// (api2.cursor.sh); where that host is unreachable — as on the recording
// machine — the attempt ends after a few seconds with "✗ Login failed" and
// the process exits with code 1.
import { readFileSync } from "node:fs";
import { noLoginProfile, noLoginScenario } from "./no-login-kit.js";
import {
	type Kit,
	type Rng,
	type ScenarioDef,
	isMain,
	runProfileCli,
} from "./scripted-kit.js";
import path from "node:path";

const SPLASH = /Press any key to log in/;
const LOGIN_LINK = /click this link to log in/;
const LOGIN_ENDED = /Login failed/;

function exitCodeFrom(eventsFile: string): number | null {
	for (const line of readFileSync(eventsFile, "utf8").split("\n")) {
		if (!line.includes('"kind":"exit"')) continue;
		const code = (JSON.parse(line) as { data?: { exitCode?: unknown } }).data
			?.exitCode;
		return typeof code === "number" ? code : null;
	}
	return null;
}

// Splash -> a key -> login link -> the attempt fails -> exit 1.
const loginFails: ScenarioDef = {
	name: "splash-login-fails",
	weight: 3,
	plan: (rng: Rng) => ({
		steps: [],
		async run(kit: Kit) {
			const { ctl } = kit;
			await ctl.waitFor(SPLASH, 90_000);
			kit.label("waiting", "driver.forced-login-dialog");
			const pause = rng.int(4_000, 60_000);
			if (rng() < 0.35) {
				await ctl.sleep(pause / 2);
				await kit.resize(rng.pick([80, 100, 140]), rng.pick([24, 30, 50]));
				await ctl.sleep(pause / 2);
			} else {
				await ctl.sleep(pause);
			}
			kit.label("unknown", "driver.answered-dialog");
			ctl.send(rng.pick(["\r", " ", "l"]));
			// The login link is the next forced prompt: the user has to sign
			// in in a browser. Labelled once it is painted, never earlier.
			await ctl.waitFor(LOGIN_LINK, 30_000);
			kit.label("waiting", "driver.forced-login-link");
			// The attempt ends by itself (no key is sent). The screen is only
			// used to STOP labelling; the failure is labelled from the exit
			// code alone.
			const deadline = Date.now() + 120_000;
			while (!ctl.exited && Date.now() < deadline) {
				if (LOGIN_ENDED.test((await ctl.screen()).join("\n"))) break;
				await ctl.sleep(50);
			}
			kit.label("unknown", "driver.login-attempt-ended");
			while (!ctl.exited && Date.now() < deadline) await ctl.sleep(50);
			if (ctl.exited) {
				const code = exitCodeFrom(ctl.eventsFile);
				if (code !== null) {
					kit.label(code === 0 ? "done" : "failed", "driver.process-exited");
				}
			}
			await ctl.sleep(rng.int(4_000, 25_000));
		},
	}),
};

export const cursorProfile = noLoginProfile(
	"cursor",
	(ctx) => ({
		command: path.join(ctx.installDir, "cursor-agent"),
		args: [],
		env: {
			XDG_CONFIG_HOME: path.join(ctx.homeDir, ".config"),
			XDG_DATA_HOME: path.join(ctx.homeDir, ".local/share"),
			XDG_CACHE_HOME: path.join(ctx.homeDir, ".cache"),
			// Never try to open a browser on the recording machine.
			NO_OPEN_BROWSER: "1",
		},
		unsetEnv: [
			"CURSOR_API_KEY",
			"CURSOR_API_KEY_FILE",
			"GROK_BUILD_API_KEY",
			"CURSOR_API_ENDPOINT",
		],
	}),
	[
		noLoginScenario("splash-ctrl-c", 2, [
			{
				screen: SPLASH,
				basis: "driver.forced-login-dialog",
				keys: ["\x03"],
				then: "unknown",
			},
		]),
		loginFails,
	],
);

if (isMain(import.meta.url)) void runProfileCli(cursorProfile);
