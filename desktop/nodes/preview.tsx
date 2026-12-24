import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../style.css";
import { many } from "./generated";
import { Nodes } from "./Nodes";

function Preview() {
	const [last, set] = useState({ id: "", message: "", count: 0 });
	return (
		<>
			<Nodes
				snapshot={many}
				open={(target, mode) =>
					set((previous) => ({
						id: target.id,
						count: previous.count + 1,
						message: `${mode === "compose" ? "New conversation on" : mode === "background" ? "Background tab" : `Open ${target.kind}`} · ${target.name}`,
					}))
				}
			/>
			{last.message && (
				<output
					className="node-preview"
					data-target={last.id}
					data-count={last.count}
				>
					{last.message}
					<button type="button" onClick={() => set({ ...last, message: "" })}>
						Close
					</button>
				</output>
			)}
		</>
	);
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Preview />);
