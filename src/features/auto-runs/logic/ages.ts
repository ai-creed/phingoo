import { formatShortAge } from "../../workspace/logic/sidebar-shell-summary";

export function formatElapsed(ms: number): string {
	const totalMinutes = Math.floor(ms / 60_000);
	if (totalMinutes < 1) return formatShortAge(ms);
	const days = Math.floor(totalMinutes / 1440);
	const hours = Math.floor(totalMinutes / 60) % 24;
	const minutes = totalMinutes % 60;
	if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
	if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
	return `${minutes}m`;
}

/** The time of day, with the date in front when it is not today's. */
export function formatStamp(iso: string, now: number): string {
	const at = new Date(iso);
	const time = at.toLocaleTimeString("en-GB", {
		hour: "2-digit",
		minute: "2-digit",
	});
	if (at.toDateString() === new Date(now).toDateString()) return time;
	const date = at.toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
	});
	return `${date} ${time}`;
}
