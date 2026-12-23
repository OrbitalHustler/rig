import { Icon } from "../icon";
import type { Conversation } from "./contract";
import "./badge.css";

export function Badge({ row }: { row: Conversation }) {
	let hue = 7;
	for (const ch of row.id) hue = (hue * 31 + ch.charCodeAt(0)) % 360;
	return (
		<span
			className="db-badge"
			role="img"
			aria-label={row.reason}
			data-tip={row.reason}
			data-section={row.section}
		>
			<span
				style={{
					backgroundColor: `hsl(${hue} 32% 27%)`,
					color: `hsl(${hue} 60% 90%)`,
				}}
			>
				<svg aria-hidden="true" viewBox="0 0 18 18">
					<path d="M3 5.5 6.3 9 3 12.5M9 12.5h5" />
				</svg>
			</span>
			{row.reason === "Finished" ? <Icon name="saved" /> : <i />}
		</span>
	);
}
