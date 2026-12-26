// Browser entry for the try-it page: the same pure detector the app runs,
// plus the old regex classifier for side-by-side comparison.
export {
	AGENT_ADAPTERS,
	AgentStateDetector,
	adapterById,
	frameFromBuffer,
	frameFromText,
	genericAdapter,
} from "../../../../services/attention/detector/index.js";
export { classifyOutput } from "../../../../src/features/terminals/logic/agent-attention.js";
