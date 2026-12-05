import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { AppDialog } from "../../../components/AppDialog";
import { PRODUCT_NAME } from "../../../../shared/constants/brand";
import type { AgentInstallStatus } from "../hooks/use-agent-install-status";
import {
	installGapKind,
	isInstallGap,
} from "../logic/use-install-gap-dismissal";

const MAX_ERROR_CHARS = 160;

function truncateError(text: string): string {
	return text.length > MAX_ERROR_CHARS
		? `${text.slice(0, MAX_ERROR_CHARS)}…`
		: text;
}

type Props = {
	open: boolean;
	onClose: () => void;
	status: AgentInstallStatus;
};

export function AgentInstallModal({ open, onClose, status }: Props) {
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [results, setResults] = useState<
		Record<string, { ok: boolean; message: string | null }>
	>({});
	const [busy, setBusy] = useState(false);
	const [pickError, setPickError] = useState<Record<string, string | null>>({});

	// Depend on the refresh callback (stable across renders via useCallback in
	// the hook), not the whole `status` object — that object is freshly built
	// on every render and would loop the effect.
	const { refresh } = status;
	useEffect(() => {
		if (open) void refresh();
	}, [open, refresh]);

	// Seed the selection once per open with every provider that has an install
	// gap, so reconnecting is a single footer click. Later provider refreshes
	// must not clobber the user's own ticks.
	const seeded = useRef(false);
	useEffect(() => {
		if (!open) {
			seeded.current = false;
			return;
		}
		if (seeded.current || status.providers.length === 0) return;
		seeded.current = true;
		setSelected(
			new Set(status.providers.filter(isInstallGap).map((p) => p.id)),
		);
	}, [open, status.providers]);

	const selectedKinds = status.providers
		.filter((p) => selected.has(p.id))
		.map(installGapKind);
	const installLabel =
		selectedKinds.length > 0 && selectedKinds.every((k) => k === "legacy")
			? "Update"
			: selectedKinds.length > 0 && selectedKinds.every((k) => k === "failed")
				? "Retry"
				: "Install";

	return (
		<AppDialog
			open={open}
			onOpenChange={(o) => {
				if (!o) onClose();
			}}
		>
			<AppDialog.Title>
				Connect your coding agents to {PRODUCT_NAME}
			</AppDialog.Title>
			<AppDialog.Body>
				<p className="shell-install-modal__subtitle">
					Installs the {PRODUCT_NAME} review skill and registers its MCP server
					so your agent can address review comments and report status.
				</p>
				{status.bindError && (
					<p className="shell-error">
						MCP server could not bind. {status.bindError}. Resolve and restart
						{PRODUCT_NAME}.
					</p>
				)}
				<ul className="shell-install-list">
					{status.providers.map((p) => {
						const enabled = p.cliAvailable;
						const result = results[p.id];
						const pickMsg = pickError[p.id];
						return (
							<li key={p.id}>
								<label>
									<input
										type="checkbox"
										disabled={!enabled || busy}
										checked={selected.has(p.id)}
										onChange={() => {
											const next = new Set(selected);
											if (next.has(p.id)) next.delete(p.id);
											else next.add(p.id);
											setSelected(next);
										}}
									/>
									{p.displayName} —{" "}
									{p.cliAvailable
										? p.cliSource === "override"
											? `CLI detected (override: ${p.cliPath})`
											: "CLI detected"
										: "CLI not found"}
									{p.configRootDetected && !p.cliAvailable && (
										<span> · config dir present</span>
									)}
									{p.installed &&
										!p.legacyInstalled &&
										!p.installIncomplete && <span> · installed</span>}
								</label>
								{p.legacyInstalled && (
									<p className="shell-info">
										Uses the old ai-14all name — updating replaces it. Files you
										added to the old skill folders are kept.
									</p>
								)}
								{p.installIncomplete && !result && (
									<p
										className="shell-error"
										title={p.lastInstallError ?? undefined}
									>
										{p.lastInstallError
											? `Last attempt didn't finish: ${truncateError(p.lastInstallError)}`
											: "Last attempt didn't finish."}
									</p>
								)}
								{!p.cliAvailable && (
									<Button
										type="button"
										variant="secondary"
										size="sm"
										disabled={busy}
										onClick={async () => {
											setPickError((m) => ({ ...m, [p.id]: null }));
											const picked = await status.pickCliPath(p.id);
											if (picked.canceled || !picked.path) return;
											let response;
											try {
												response = await status.setCliOverride(
													p.id,
													picked.path,
												);
											} catch (e) {
												setPickError((m) => ({
													...m,
													[p.id]: (e as Error).message,
												}));
												return;
											}
											// Use the response payload, not status.providers —
											// the latter reflects the closed-over render and is stale.
											const refreshed = response.providers.find(
												(r) => r.id === p.id,
											);
											if (refreshed && !refreshed.cliAvailable) {
												setPickError((m) => ({
													...m,
													[p.id]: `Selected file is not a usable ${p.displayName} CLI`,
												}));
											}
										}}
									>
										Locate {p.displayName} CLI…
									</Button>
								)}
								{pickMsg && <p className="shell-error">{pickMsg}</p>}
								{result && (
									<p className={result.ok ? "shell-info" : "shell-error"}>
										{result.ok
											? (result.message ?? (
													<>
														Installed <Icon name="check" />
													</>
												))
											: `Failed: ${result.message}`}
									</p>
								)}
							</li>
						);
					})}
				</ul>
			</AppDialog.Body>
			<AppDialog.Footer>
				<Button
					type="button"
					variant="secondary"
					size="sm"
					onClick={onClose}
					disabled={busy}
				>
					Close
				</Button>
				<Button
					type="button"
					variant="default"
					size="sm"
					disabled={selected.size === 0 || busy}
					onClick={async () => {
						setBusy(true);
						const r = await status.install(
							Array.from(selected) as ("claude-code" | "codex" | "ezio")[],
						);
						const map: Record<string, { ok: boolean; message: string | null }> =
							{};
						for (const item of r)
							map[item.id] = { ok: item.ok, message: item.message };
						setResults(map);
						setBusy(false);
					}}
				>
					{installLabel}
				</Button>
			</AppDialog.Footer>
		</AppDialog>
	);
}
