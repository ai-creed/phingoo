import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";

const defaultRoot = (home: string) => join(home, ".ai-whisper");

/** The app's whisper root, absolute: whisper runs in another directory than the app, where a relative one would name another place. */
export function appStateRoot(options: {
	configured: string | undefined;
	cwd: string;
	home: string;
}): string {
	return options.configured
		? resolve(options.cwd, options.configured)
		: defaultRoot(options.home);
}

export async function rootToName(options: {
	stateRoot: string;
	env: NodeJS.ProcessEnv;
	home: string;
}): Promise<string | null> {
	const whispersOwn =
		options.env.AI_WHISPER_STATE_ROOT || defaultRoot(options.home);
	const resolved = (path: string) => realpath(path).catch(() => path);
	const [shown, own] = await Promise.all([
		resolved(options.stateRoot),
		resolved(whispersOwn),
	]);
	return shown === own ? null : options.stateRoot;
}
