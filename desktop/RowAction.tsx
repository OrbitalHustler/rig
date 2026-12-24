import type { ComponentProps } from "react";

type Props = Omit<ComponentProps<"button">, "type">;

// A successful action can move a different row under the pointer. The
// browser counts clicks across rows and reports zero for keyboard activation.
export function RowAction({ onClick, ...props }: Props) {
	return (
		<button
			{...props}
			type="button"
			onClick={(event) => {
				if (event.detail > 1) return;
				onClick?.(event);
			}}
		/>
	);
}
