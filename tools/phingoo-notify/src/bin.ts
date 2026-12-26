import { main } from "./cli.js";

main({
	argv: process.argv.slice(2),
	env: process.env,
	cwd: process.cwd(),
	stdout: process.stdout,
	stderr: process.stderr,
	stdin: process.stdin,
	platform: process.platform,
	onResize: (cb) => {
		const handler = () =>
			cb(process.stdout.columns ?? 80, process.stdout.rows ?? 24);
		process.stdout.on("resize", handler);
		return () => process.stdout.off("resize", handler);
	},
	waitForStop: () =>
		new Promise<void>((resolve) => {
			process.once("SIGINT", resolve);
			process.once("SIGTERM", resolve);
		}),
}).then(
	(code) => process.exit(code),
	(err) => {
		process.stderr.write(
			`phingoo-notify: ${err instanceof Error ? err.message : String(err)}\n`,
		);
		process.exit(1);
	},
);
