import type { Provider } from "../hooks/use-agent-install-status";

/** The first-run CTA shows only when nothing is installed, legacy, or half-installed. */
export function installCtaVisible(providers: Provider[]): boolean {
	return (
		providers.length > 0 &&
		providers.every(
			(p) => !p.installed && !p.legacyInstalled && !p.installIncomplete,
		)
	);
}
