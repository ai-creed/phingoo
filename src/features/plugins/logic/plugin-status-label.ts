import type { PluginRuntimeStatus } from "../../../../shared/models/ecosystem-plugin";

export function pluginStatusLabel(status: PluginRuntimeStatus): string {
	switch (status.state) {
		case "not-installed":
			return "not installed";
		case "installed-off":
			return "installed, off";
		case "on-healthy":
			return status.limited ? "on — limited (upgrade for live events)" : "on";
		case "degraded":
			return `degraded — ${status.reason}`;
		case "incompatible":
			return `incompatible — found ${status.found}, requires ${status.required}`;
		case "unsupported":
			return status.reason;
	}
}

export function pluginStatusWord(status: PluginRuntimeStatus): string {
	switch (status.state) {
		case "not-installed":
			return "not installed";
		case "installed-off":
			return "off";
		case "on-healthy":
			return "on";
		default:
			return status.state;
	}
}
