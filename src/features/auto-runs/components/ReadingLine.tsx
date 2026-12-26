import type React from "react";

export function ReadingLine({
	children,
}: {
	children: React.ReactNode;
}): React.ReactElement {
	return <div className="ld">{children}</div>;
}
