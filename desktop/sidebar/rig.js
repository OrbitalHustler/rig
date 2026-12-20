import { h_flex, v_flex } from "gpui-base";
import { div, svg } from "gpui-kit";
import {
	agents,
	checking,
	exec,
	panes,
	spaces,
	terminals,
	window,
} from "herdr";
import { associations, candidate, sidebarRows } from "./associations.js";
import { source } from "./source.js";

export class RigLinks {
	constructor(cx) {
		this.folded = new Set();
		this.rows = [];
		if (checking() || !source.binary?.startsWith("/")) return;
		const refresh = (cx) => {
			if (this.busy || !window()?.visible) return;
			if (!terminals().some((t) => candidate(t, source))) {
				this.rows = [];
				return;
			}
			this.busy = true;
			cx.spawn(async (cx) => {
				let rows = [];
				try {
					const args = ["--sidebar"];
					if (source.database !== undefined) args.push(source.database);
					const r = await exec(source.binary, args, {
						timeout: 1400,
					});
					if (r.code === 0) rows = sidebarRows(r.stdout);
				} catch {
					/* Missing helper or busy database leaves the native UI usable. */
				}
				this.busy = false;
				if (JSON.stringify(this.rows) !== JSON.stringify(rows)) {
					this.rows = rows;
					cx.notify();
				}
			});
		};
		refresh(cx);
		cx.timer.every(2000, refresh);
	}
	header(t, { link, members, key }, id, status, active) {
		const open = !this.folded.has(key);
		return h_flex()
			.id(`rig-page-${id}`)
			.h(26)
			.px(8)
			.gap(6)
			.flex_none()
			.items_center()
			.rounded(6)
			.when(active && !open, (el) => el.bg(t.selected))
			.hover((s) => s.bg(t.hover))
			.cursor_pointer()
			.tooltip(link.page)
			.on_click((_e, cx) => {
				if (open) this.folded.add(key);
				else this.folded.delete(key);
				cx.notify();
			})
			.child(
				svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`)
					.size(12)
					.flex_none()
					.text_color(ink(t)),
			)
			.child(
				div()
					.flex_1()
					.truncate()
					.text_size(12)
					.font_semibold()
					.text_color(ink(t))
					.child(link.page),
			)
			.when(Boolean(status), (el) => el.child(status))
			.child(
				div()
					.flex_none()
					.text_size(11.5)
					.text_color(t.muted)
					.child(String(members.length)),
			);
	}
	current(all = terminals(), list = agents(), sp = spaces()) {
		return associations(source, this.rows, all, list, sp, panes());
	}
}

export function tint(el, t, selected) {
	const cyan = light(t) ? "#008394" : "#3de1ef";
	return el
		.mb(2)
		.when(selected, (e) => e.border(1).border_color(`${cyan}90`))
		.bg(cyan + (selected ? "42" : "19"))
		.hover((s) => s.bg(cyan + (selected ? "51" : "2b")));
}
// Keep small text darker on Paper and lighter on Graphite than the wash.
function light(t) {
	return Number.parseInt(t.chrome.slice(1, 3), 16) > 128;
}
function ink(t) {
	return light(t) ? "#004c56" : "#9af4fc";
}
export function badge(t) {
	return h_flex()
		.size(19)
		.flex_none()
		.items_center()
		.justify_center()
		.rounded(5)
		.bg(`${t.ansi6}21`)
		.child(svg("mods/rig-side/rig.svg").size(14).text_color(ink(t)));
}
export function caption(t, link) {
	return v_flex()
		.flex_1()
		.min_w(0)
		.justify_center()
		.child(
			div()
				.truncate()
				.font_medium()
				.text_size(13)
				.line_height("17px")
				.text_color(t.foreground)
				.child(link.primary),
		)
		.child(
			div()
				.truncate()
				.text_size(11.5)
				.line_height("16px")
				.text_color(ink(t))
				.child(link.secondary),
		);
}
