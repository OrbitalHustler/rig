import { useEffect, useRef } from "react";

export function Tip() {
	const tip = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = tip.current;
		const host = el?.parentElement;
		if (!el || !host) return;
		let timer: number | undefined;
		let current: HTMLElement | null = null;
		function hide() {
			window.clearTimeout(timer);
			current = null;
			if (el) el.hidden = true;
		}
		function show(event: Event) {
			const item =
				event.target instanceof Element
					? event.target.closest<HTMLElement>("[data-tip]")
					: null;
			if (!el || current === item) return;
			const quick = !el.hidden;
			hide();
			if (!item) return;
			current = item;
			timer = window.setTimeout(
				() => {
					if (!item.isConnected) return;
					el.textContent = item.dataset.tip ?? "";
					el.hidden = false;
					const box = item.getBoundingClientRect();
					const w = el.offsetWidth,
						h = el.offsetHeight;
					el.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, box.left + (box.width - w) / 2))}px`;
					el.style.top = `${box.top > h + 12 ? box.top - h - 8 : Math.min(box.bottom + 8, innerHeight - h - 8)}px`;
				},
				quick ? 40 : 350,
			);
		}
		host.addEventListener("mouseover", show);
		host.addEventListener("focusin", show);
		const events = ["scroll", "pointerdown", "keydown", "focusout"] as const;
		for (const event of events) host.addEventListener(event, hide, true);
		host.addEventListener("mouseleave", hide);
		return () => {
			hide();
			host.removeEventListener("mouseover", show);
			host.removeEventListener("focusin", show);
			for (const event of events) host.removeEventListener(event, hide, true);
			host.removeEventListener("mouseleave", hide);
		};
	}, []);
	return <div hidden role="tooltip" className="db-tip" ref={tip} />;
}
