export const labels = {
	unsorted: "Unsorted",
	active: "In progress",
	done: "Done",
};

export function place(columns, ids) {
	const remaining = new Set(ids);
	const visible = {};
	for (const column of Object.keys(labels)) {
		visible[column] = columns[column].filter((id) => remaining.delete(id));
	}
	const unplaced = [...remaining];
	visible.unsorted.push(...unplaced);
	return { visible, unplaced };
}
