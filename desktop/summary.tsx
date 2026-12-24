import type { ReactNode } from "react";
import { Icon } from "./icon";
import "./summary.css";

export function Summary({
	children,
	className = "",
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<summary className={`disclosure ${className}`}>
			<Icon name="chevron" />
			{children}
		</summary>
	);
}
