import { execFile } from "node:child_process";
import type {
	AttentionHookAction,
	AttentionHookCliStatus,
	AttentionHookResult,
	AttentionHookTarget,
} from "../../shared/contracts/attention-hooks.js";
import {
	formatHookReport,
	hookStatus,
	installHooks,
	uninstallHooks,
	type HookInstallOptions,
	type HookInstallReport,
	type HookStatus,
	type HookTargetId,
} from "./hook-installer/index.js";

// The app-facing face of the hook installer (Settings → Attention → "Agent
// hooks"). The installer itself (`hook-installer/`) stays a plain library
// shared with `phingoo-notify`; this adds what the settings UI needs:
// one status row per CLI that is set up on this machine, a preview that is a
// real dry run, and apply — each for exactly one CLI, named by id.
//
// Nothing here runs unless the user asks: there is no install at startup and
// no "repair". Reading the status writes nothing.

type InstallerApi = {
	hookStatus(opts: HookInstallOptions): HookStatus[];
	installHooks(opts: HookInstallOptions): HookInstallReport;
	uninstallHooks(opts: HookInstallOptions): HookInstallReport;
};

export type HookInstallServiceDeps = {
	home?: string;
	env?: Record<string, string | undefined>;
	now?: () => number;
	/**
	 * Installed version of a CLI binary ("2.1.358"), or null. Claude Code
	 * validates its settings, so newer hook events are only written for a
	 * version known to accept them; an unknown version gets the base set.
	 */
	versionOf?: (binary: string) => Promise<string | null>;
	installer?: InstallerApi;
};

/** CLIs whose installed version changes what is written. */
const VERSIONED_BINARIES: Partial<Record<HookTargetId, string>> = {
	claude: "claude",
};

function defaultVersionOf(binary: string): Promise<string | null> {
	return new Promise((resolve) => {
		execFile(binary, ["--version"], { timeout: 5000 }, (err, stdout) => {
			const m = err ? null : /\d+\.\d+\.\d+/.exec(String(stdout));
			resolve(m ? m[0] : null);
		});
	});
}

export class HookInstallService {
	private readonly installer: InstallerApi;
	private readonly versionOf: (binary: string) => Promise<string | null>;
	private readonly versions = new Map<HookTargetId, Promise<string | null>>();

	constructor(private readonly deps: HookInstallServiceDeps = {}) {
		this.installer = deps.installer ?? {
			hookStatus,
			installHooks,
			uninstallHooks,
		};
		this.versionOf = deps.versionOf ?? defaultVersionOf;
	}

	/** One row per supported CLI that is set up on this machine. Read-only. */
	async status(): Promise<AttentionHookCliStatus[]> {
		const rows: AttentionHookCliStatus[] = [];
		for (const s of this.installer.hookStatus(this.baseOptions())) {
			if (!s.present && !s.installed) continue;
			rows.push(await this.describe(s));
		}
		return rows;
	}

	/** What `action` would change for this CLI. Writes nothing. */
	preview(
		target: AttentionHookTarget,
		action: AttentionHookAction,
	): Promise<AttentionHookResult> {
		return this.run(target, action, true);
	}

	/** Install or remove this CLI's hooks. Only ever called on a user click. */
	apply(
		target: AttentionHookTarget,
		action: AttentionHookAction,
	): Promise<AttentionHookResult> {
		return this.run(target, action, false);
	}

	// ---------------------------------------------------------------------

	private baseOptions(): HookInstallOptions {
		return { home: this.deps.home, env: this.deps.env, now: this.deps.now };
	}

	private version(target: HookTargetId): Promise<string | null> {
		const binary = VERSIONED_BINARIES[target];
		if (!binary) return Promise.resolve(null);
		let cached = this.versions.get(target);
		if (!cached) {
			// Asked once per app run; a CLI updated meanwhile gets the events
			// its previous version accepted, which the new one accepts too.
			cached = this.versionOf(binary).catch(() => null);
			this.versions.set(target, cached);
		}
		return cached;
	}

	private async options(
		target: HookTargetId,
		dryRun: boolean,
	): Promise<HookInstallOptions> {
		return {
			...this.baseOptions(),
			targets: [target],
			dryRun,
			versions: { [target]: await this.version(target) },
		};
	}

	private async describe(s: HookStatus): Promise<AttentionHookCliStatus> {
		// A dry-run install is the one honest way to learn whether the files
		// can be edited: it runs the same planner the real install does.
		const plan = this.installer.installHooks(await this.options(s.target, true))
			.targets[0];
		const problem =
			plan?.status === "error"
				? (plan.files.find((f) => f.error)?.error ??
					plan.notes[plan.notes.length - 1] ??
					"configuration could not be read")
				: null;
		return {
			target: s.target,
			label: s.label,
			state:
				problem !== null
					? "cannot-parse"
					: s.installed
						? "installed"
						: "not-installed",
			installed: s.installed,
			updateAvailable:
				s.installed && problem === null && plan?.status === "changed",
			problem,
		};
	}

	private async run(
		target: AttentionHookTarget,
		action: AttentionHookAction,
		dryRun: boolean,
	): Promise<AttentionHookResult> {
		const options = await this.options(target, dryRun);
		const report =
			action === "install"
				? this.installer.installHooks(options)
				: this.installer.uninstallHooks(options);
		const after = this.installer
			.hookStatus({ ...this.baseOptions(), targets: [target] })
			.find((s) => s.target === target);
		return {
			target,
			action,
			dryRun,
			outcome: report.targets[0]?.status ?? "skipped",
			report: formatHookReport(report),
			status: after ? await this.describe(after) : null,
		};
	}
}
