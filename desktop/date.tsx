import { useEffect, useState } from "react";

export function useSeconds() {
	const [now, tick] = useState(() => Math.floor(Date.now() / 1000));
	useEffect(() => {
		const timer = setInterval(() => tick(Math.floor(Date.now() / 1000)), 30000);
		return () => clearInterval(timer);
	}, []);
	return now;
}

const month = new Intl.DateTimeFormat("en", { month: "long", year: "numeric" });
const time = new Intl.DateTimeFormat("en-GB", {
	hour: "2-digit",
	minute: "2-digit",
});
const weekday = new Intl.DateTimeFormat("en", { weekday: "long" });
const short = new Intl.DateTimeFormat("en-GB", {
	month: "short",
	day: "numeric",
});
export const date = new Intl.DateTimeFormat("en-GB", {
	month: "short",
	day: "numeric",
	year: "numeric",
});
export const full = new Intl.DateTimeFormat("en-GB", {
	weekday: "long",
	day: "numeric",
	month: "long",
	year: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	timeZoneName: "short",
});

export function group(when: Date) {
	const today = new Date();
	today.setHours(0, 0, 0, 0);
	const week = new Date(today);
	week.setDate(today.getDate() - ((today.getDay() + 6) % 7));

	return when >= today
		? "Today"
		: when >= week
			? "This week"
			: month.format(when);
}
export function Stamp({
	at,
	mode = "short",
}: {
	at: number;
	mode?: "short" | "clock" | "day";
}) {
	const when = new Date(at);
	const heading = group(when);
	const format =
		mode === "clock" || (mode === "short" && heading === "Today")
			? time
			: mode === "short" && heading === "This week"
				? weekday
				: when.getFullYear() === new Date().getFullYear()
					? short
					: date;
	return (
		<time title={full.format(when)} dateTime={when.toISOString()}>
			{format.format(when)}
		</time>
	);
}
export function clock(at: number) {
	return time.format(at * 1000);
}
