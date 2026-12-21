// Keep the observer on the scroll container. The current row can change
// independently of its size, and ordinary scrolling should stay untouched.
export function revealOnResize(selector: string) {
	return (container: HTMLElement | null) => {
		if (!container) return;
		const observer = new ResizeObserver(() => {
			container.querySelector(selector)?.scrollIntoView({ block: "nearest" });
		});
		observer.observe(container);
		return () => observer.disconnect();
	};
}
