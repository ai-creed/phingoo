import type { OffsetCache } from "../../services/usage/scanner.js";
import type { TelemetryDriver } from "../../services/usage/providers/types.js";
import type { DailyLedger } from "../../services/usage/ledger.js";
import type { ProviderRateLimits } from "../../shared/models/usage.js";
import type {
	loadPersistedState as LoadPersistedState,
	sweepFiles as SweepFiles,
} from "../../services/usage/sweep.js";

export declare const loadPersistedState: typeof LoadPersistedState;
export declare const sweepFiles: typeof SweepFiles;
export declare function saveState(
	path: string,
	ledger: DailyLedger,
	offsets: OffsetCache,
	codexLimits: ProviderRateLimits | null,
): void;
export declare const ezioDriver: TelemetryDriver;
