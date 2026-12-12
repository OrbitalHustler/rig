import {
	AssistantRuntimeProvider,
	MessagePrimitive,
	type ThreadMessageLike,
	ThreadPrimitive,
	useExternalStoreRuntime,
} from "@assistant-ui/react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

type Message = {
	role: "user" | "assistant";
	text: string;
	tools: Record<string, { title: string; status: string }>;
};
type Chat = {
	workspace: string;
	agent: string;
	turn: number;
	status:
		| "Starting"
		| "Ready"
		| "Switching"
		| "Streaming"
		| "Cancelling"
		| "Complete"
		| "Cancelled"
		| "Failed"
		| "Offline";
	messages: Message[];
	modes: null | {
		currentModeId: string;
		availableModes: { id: string; name: string }[];
	};
	pending: Record<
		string,
		{
			title: string;
			input: unknown;
			options: { optionId: string; name: string }[];
		}
	>;
};

function convertMessage(message: Message, index: number): ThreadMessageLike {
	const tools = Object.values(message.tools).map(
		(tool) => `${tool.title} · ${tool.status}`,
	);
	return {
		id: String(index),
		role: message.role,
		content: [...tools, message.text].join("\n"),
	};
}
const components = {
	UserMessage: () => (
		<article className="user">
			<MessagePrimitive.Parts />
		</article>
	),
	AssistantMessage: () => (
		<article className="assistant">
			<MessagePrimitive.Parts />
		</article>
	),
};

function Conversation({
	chat,
	socket,
	connected,
}: {
	chat: Chat;
	socket: WebSocket;
	connected: boolean;
}) {
	const [draft, setDraft] = useState("");
	const running = chat.status === "Streaming";
	const idle =
		connected &&
		["Ready", "Complete", "Cancelled", "Failed"].includes(chat.status);
	const send = (command: object) =>
		socket.send(JSON.stringify({ turn: chat.turn, ...command }));
	const runtime = useExternalStoreRuntime({
		messages: chat.messages,
		convertMessage,
		isRunning: running,
		onNew: async (message) => {
			const part = message.content[0];
			if (part?.type === "text") send({ action: "prompt", text: part.text });
		},
	});
	return (
		<AssistantRuntimeProvider runtime={runtime}>
			<header>
				<strong>Rig</strong>
				<span>Local / {chat.agent}</span>
				<output>{connected ? chat.status : "Disconnected"}</output>
			</header>
			<main>
				<ThreadPrimitive.Viewport asChild>
					<section aria-label="Conversation">
						{!chat.messages.length && (
							<div className="welcome">
								<small>LOCAL WORKSPACE</small>
								<h1>What are we working on?</h1>
								<p>
									{chat.agent === "Simulator"
										? "Try “permission” to review a file write, or send a message to see it echoed."
										: "Send a message to Claude in this scratch directory."}
								</p>
							</div>
						)}
						<ThreadPrimitive.Messages components={components} />
					</section>
				</ThreadPrimitive.Viewport>
				<footer>
					{(!connected || chat.status === "Offline") && (
						<p role="alert">
							{connected
								? "Agent unavailable. Restart Rig to begin a new session."
								: "Connection lost. Reload to reconnect."}
						</p>
					)}
					{chat.status === "Failed" && (
						<p role="alert">The agent could not complete this request.</p>
					)}
					{Object.entries(chat.pending).map(([id, item]) => (
						<aside key={id}>
							{item.title}
							{item.input != null && (
								<code>{JSON.stringify(item.input, null, 2)}</code>
							)}
							{item.options.map((option) => (
								<button
									type="button"
									disabled={!connected}
									key={option.optionId}
									onClick={() =>
										send({
											action: "choose",
											request: Number(id),
											option: option.optionId,
										})
									}
								>
									{option.name}
								</button>
							))}
						</aside>
					))}
					<form
						onSubmit={(event) => {
							event.preventDefault();
							if (idle && draft.trim()) {
								runtime.thread.append({
									role: "user",
									content: [{ type: "text", text: draft }],
								});
								setDraft("");
							}
						}}
					>
						<textarea
							aria-label="Message"
							placeholder={`Message ${chat.agent}…`}
							value={draft}
							maxLength={10000}
							onChange={(event) => setDraft(event.target.value)}
							onKeyDown={(e) => {
								if (
									e.key === "Enter" &&
									!e.shiftKey &&
									!e.nativeEvent.isComposing
								) {
									e.preventDefault();
									e.currentTarget.form?.requestSubmit();
								}
							}}
						/>
						<div className="controls">
							{chat.modes && (
								<select
									aria-label="Mode"
									disabled={!idle}
									value={chat.modes.currentModeId}
									onChange={(event) =>
										send({ action: "mode", id: event.target.value })
									}
								>
									{chat.modes.availableModes.map((mode) => (
										<option key={mode.id} value={mode.id}>
											{mode.name}
										</option>
									))}
								</select>
							)}
							{running ? (
								<button
									type="button"
									disabled={!connected}
									onClick={() => send({ action: "cancel" })}
								>
									Cancel
								</button>
							) : (
								<button type="submit" disabled={!idle || !draft.trim()}>
									Send ↑
								</button>
							)}
						</div>
					</form>
					<code>{chat.workspace}</code>
				</footer>
			</main>
		</AssistantRuntimeProvider>
	);
}

function App() {
	const [socket, setSocket] = useState<WebSocket>();
	const [chat, setChat] = useState<Chat>();
	const [connected, setConnected] = useState(true);
	useEffect(() => {
		const socket = new WebSocket(`ws://${location.host}/ws`);
		setSocket(socket);
		socket.onmessage = (event) => setChat(JSON.parse(event.data));
		socket.onclose = () => setConnected(false);
		return () => socket.close();
	}, []);
	return chat && socket ? (
		<Conversation chat={chat} socket={socket} connected={connected} />
	) : (
		<p>{connected ? "Connecting…" : "Disconnected"}</p>
	);
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
