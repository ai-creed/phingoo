import { PRODUCT_NAME } from "../../../../shared/constants/brand";
import type { Provider } from "../hooks/use-agent-install-status";
import {
	installGapKind,
	installGapSignature,
	isInstallGap,
	useInstallGapDismissal,
} from "../logic/use-install-gap-dismissal";

type Props = {
	providers: Provider[];
	onInstall: () => void;
};

/**
 * Slim, dismissible top-of-app strip shown when the app's agent integration is
 * incomplete — at least one detected CLI has no skill/MCP wired. Reuses the
 * existing install modal via onInstall. Renders nothing when there is no gap or
 * the current gap was already dismissed.
 */
export function IncompleteInstallBanner({
	providers,
	onInstall,
}: Props): React.ReactElement | null {
	const signature = installGapSignature(providers);
	const { visible, dismiss } = useInstallGapDismissal(signature);
	if (!visible) return null;

	// `visible` guarantees signature !== "", so there is at least one gap.
	const gaps = providers.filter(isInstallGap);
	const kinds = new Set(gaps.map(installGapKind));
	const single = gaps.length === 1;
	let message: string;
	let action = "Install…";
	if (kinds.size === 1 && kinds.has("legacy")) {
		action = "Update…";
		message = single
			? `⚡ ai-14all is now ${PRODUCT_NAME} — reconnect ${gaps[0].displayName} to update its review and status tools`
			: `⚡ ai-14all is now ${PRODUCT_NAME} — reconnect ${gaps.length} agents to update`;
	} else if (kinds.size === 1 && kinds.has("failed")) {
		action = "Retry…";
		message = single
			? `⚡ Connecting ${gaps[0].displayName} to ${PRODUCT_NAME} didn't finish — retry`
			: `⚡ ${gaps.length} agents didn't finish connecting — retry`;
	} else {
		message = single
			? `⚡ Connect ${gaps[0].displayName} to ${PRODUCT_NAME} — let it fix review comments and report status`
			: `⚡ ${gaps.length} agents aren't connected to ${PRODUCT_NAME}`;
	}

	return (
		<div
			className="shell-install-banner"
			role="status"
			data-testid="incomplete-install-banner"
		>
			<span className="shell-install-banner__msg">{message}</span>
			<div className="shell-install-banner__actions">
				<button
					type="button"
					className="shell-install-banner__install"
					onClick={onInstall}
				>
					{action}
				</button>
				<button
					type="button"
					className="shell-install-banner__dismiss"
					aria-label="Dismiss"
					onClick={dismiss}
				>
					×
				</button>
			</div>
		</div>
	);
}
