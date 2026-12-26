import { realpath } from "node:fs/promises";
import { join } from "node:path";

export async function rootToName(options: {
	stateRoot: string;
	env: NodeJS.ProcessEnv;
	home: string;
}): Promise<string | null> {
	const whispersOwn =
		options.env.AI_WHISPER_STATE_ROOT || join(options.home, ".ai-whisper");
	const resolved = (path: string) => realpath(path).catch(() => path);
	const [shown, own] = await Promise.all([
		resolved(options.stateRoot),
		resolved(whispersOwn),
	]);
	return shown === own ? null : options.stateRoot;
}
