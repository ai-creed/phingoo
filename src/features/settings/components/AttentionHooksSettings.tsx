import { useEffect, useState } from "react";
import type {
	AttentionHookAction,
	AttentionHookCliStatus,
	AttentionHookResult,
	AttentionHookTarget,
} from "../../../../shared/contracts/attention-hooks";
import { attentionHooks } from "../../../lib/attention-client";

const STATE_LABEL: Record<AttentionHookCliStatus["state"], string> = {
	installed: "installed",
	"not-installed": "not installed",
	"cannot-parse": "cannot parse",
};

const FAILED = "Could not reach the hook installer. Try again.";

/** The action "Preview changes" previews: what the main button would do. */
function nextAction(status: AttentionHookCliStatus): AttentionHookAction {
	return status.installed && !status.updateAvailable ? "uninstall" : "install";
}

function resultHeading(result: AttentionHookResult, label: string): string {
	const verb = result.action === "install" ? "Installing" : "Removing";
	if (result.outcome === "error") {
		return `${label}: nothing was changed — see below.`;
	}
	if (result.dryRun) {
		return result.outcome === "changed"
			? `${verb} hooks for ${label} would change:`
			: `${verb} hooks for ${label} would change nothing.`;
	}
	return result.outcome === "changed"
		? `${label}: hooks ${result.action === "install" ? "installed" : "removed"}.`
		: `${label}: nothing to change.`;
}

/**
 * Settings → Attention → "Agent hooks". Opt-in only: nothing is written
 * until the user presses Install / Remove for one CLI, and "Preview changes"
 * shows the exact edit first (a dry run in main). The renderer names CLIs by
 * id; main knows the files.
 */
export function AttentionHooksSettings(): React.ReactElement | null {
	const hooks = attentionHooks();
	const available = hooks !== null;
	const [rows, setRows] = useState<AttentionHookCliStatus[] | null>(null);
	const [busy, setBusy] = useState<AttentionHookTarget | null>(null);
	const [result, setResult] = useState<AttentionHookResult | null>(null);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		const bridge = attentionHooks();
		if (!bridge) return;
		let stale = false;
		bridge
			.status()
			.then((next) => {
				if (!stale) setRows(next);
			})
			.catch(() => {
				if (!stale) setFailed(true);
			});
		return () => {
			stale = true;
		};
	}, [available]);

	if (!hooks) return null;

	async function run(
		target: AttentionHookTarget,
		action: AttentionHookAction,
		dryRun: boolean,
	) {
		if (!hooks) return;
		setBusy(target);
		setFailed(false);
		try {
			const next = await (dryRun
				? hooks.preview({ target, action })
				: hooks.apply({ target, action }));
			setResult(next);
			const status = next.status;
			if (status) {
				setRows(
					(current) =>
						current?.map((row) => (row.target === target ? status : row)) ??
						current,
				);
			}
		} catch {
			setFailed(true);
		} finally {
			setBusy(null);
		}
	}

	const resultLabel =
		result && (rows?.find((r) => r.target === result.target)?.label ?? "");

	return (
		<div
			className="settings-dialog__hooks"
			data-testid="settings-attention-hooks"
		>
			<h4 className="settings-dialog__subtitle">Agent hooks (optional)</h4>
			<p className="settings-dialog__help">
				Hooks let an agent tell Phingoo the moment it needs you, and make agents
				in other terminals visible. Installing edits that agent&apos;s own
				configuration file; a backup is kept and Remove undoes it. Nothing is
				installed unless you press Install.
			</p>
			{rows !== null && rows.length === 0 ? (
				<p className="settings-dialog__help">
					No supported agent CLI is set up on this machine.
				</p>
			) : null}
			{rows?.map((row) => (
				<div
					className="settings-dialog__hook-row"
					key={row.target}
					data-testid={`settings-attention-hooks-${row.target}`}
				>
					<span className="settings-dialog__hook-name">{row.label}</span>
					<span
						className="settings-dialog__hook-state"
						data-state={row.state}
						title={row.problem ?? undefined}
					>
						{STATE_LABEL[row.state]}
						{row.updateAvailable ? " · update available" : ""}
					</span>
					<span className="settings-dialog__hook-actions">
						<button
							type="button"
							className="settings-dialog__action"
							disabled={busy !== null}
							onClick={() => void run(row.target, nextAction(row), true)}
							aria-label={`Preview changes for ${row.label}`}
						>
							Preview changes
						</button>
						<button
							type="button"
							className="settings-dialog__action"
							disabled={
								busy !== null ||
								row.state === "cannot-parse" ||
								(row.installed && !row.updateAvailable)
							}
							onClick={() => void run(row.target, "install", false)}
							aria-label={`${row.updateAvailable ? "Update" : "Install"} hooks for ${row.label}`}
						>
							{row.updateAvailable ? "Update" : "Install"}
						</button>
						<button
							type="button"
							className="settings-dialog__action"
							disabled={busy !== null || !row.installed}
							onClick={() => void run(row.target, "uninstall", false)}
							aria-label={`Remove hooks for ${row.label}`}
						>
							Remove
						</button>
					</span>
				</div>
			))}
			{rows
				?.filter((row) => row.problem !== null)
				.map((row) => (
					<p key={row.target} className="settings-dialog__error" role="alert">
						{row.label}: {row.problem}. The file was left untouched.
					</p>
				))}
			{failed ? (
				<p className="settings-dialog__error" role="alert">
					{FAILED}
				</p>
			) : null}
			{result ? (
				<div
					className="settings-dialog__hook-result"
					data-testid="settings-attention-hooks-result"
				>
					<p className="settings-dialog__help" role="status">
						{resultHeading(result, resultLabel || result.target)}
					</p>
					{result.report ? (
						<pre className="settings-dialog__hook-report">{result.report}</pre>
					) : null}
				</div>
			) : null}
		</div>
	);
}
