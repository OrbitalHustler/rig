import { connect } from "./client.js";

const [minus, plus] = document.querySelectorAll("main button");
const counter = connect({
	describe: ({ delta }) => (delta === 1 ? "Add one" : "Subtract one"),
	render(state, editable) {
		if (state) document.querySelector("output").value = state.count;
		minus.disabled = plus.disabled = !editable;
	},
});
minus.onclick = () => counter.submit({ delta: -1 });
plus.onclick = () => counter.submit({ delta: 1 });
