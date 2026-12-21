export type CompanionSlot = { processId: string; slotIndex: number };

export function companionTabs(
	slotProcessIds: (string | null)[],
): CompanionSlot[] {
	const tabs: CompanionSlot[] = [];
	slotProcessIds.forEach((processId, slotIndex) => {
		if (processId) tabs.push({ processId, slotIndex });
	});
	return tabs;
}

/** The slot to show: the active process if it sits in a slot, else the first slot holding a process. */
export function resolveCompanionSlot(
	slotProcessIds: (string | null)[],
	activeProcessSessionId: string | null,
): CompanionSlot | null {
	const tabs = companionTabs(slotProcessIds);
	return (
		tabs.find((tab) => tab.processId === activeProcessSessionId) ??
		tabs[0] ??
		null
	);
}
