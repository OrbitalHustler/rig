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
	outcome: Chat["status"] | null;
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
		content: [
			...tools,
			message.text,
			message.outcome === "Offline"
				? "Turn interrupted"
				: message.outcome === "Cancelled"
					? "Turn cancelled"
					: message.outcome === "Failed"
						? "Turn failed"
						: "",
		]
			.filter(Boolean)
			.join("\n"),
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

function App() {
	const [socket, setSocket] = useState<WebSocket>();
	const [chat, setChat] = useState<Chat>();
	const [connected, setConnected] = useState(true);
	const [draft, setDraft] = useState("");
	const [submission, setSubmission] = useState<"idle" | "waiting" | "rejected">(
		"idle",
	);
	useEffect(() => {
		const socket = new WebSocket(`ws://${location.host}/ws`);
		setSocket(socket);
		socket.onmessage = (event) => {
			const frame: Chat | { accepted: boolean } = JSON.parse(event.data);
			if ("accepted" in frame) {
				if (frame.accepted) setDraft("");
				setSubmission(frame.accepted ? "idle" : "rejected");
			} else setChat(frame);
		};
		socket.onclose = () => setConnected(false);
		return () => socket.close();
	}, []);
	if (!socket || !chat)
		return <p>{connected ? "Connecting…" : "Disconnected"}</p>;
	const running = chat.status === "Streaming";
	const waiting = submission === "waiting";
	const idle =
		connected &&
		!waiting &&
		["Ready", "Complete", "Cancelled", "Failed"].includes(chat.status);
	const unavailable =
		chat.modes &&
		!chat.modes.availableModes.some(
			(mode) => mode.id === chat.modes?.currentModeId,
		);
	const send = (command: object) =>
		socket.send(JSON.stringify({ turn: chat.turn, ...command }));
	function submit(text: string) {
		if (
			idle &&
			!unavailable &&
			text.trim() &&
			socket?.readyState === WebSocket.OPEN
		) {
			setSubmission("waiting");
			send({
				action: "prompt",
				text,
				mode: chat?.modes?.currentModeId ?? null,
			});
		}
	}
	return (
		<Conversation chat={chat} submit={submit}>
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
								: waiting
									? "Delivery unconfirmed. Copy your draft before reloading and check the conversation before resending."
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
					{submission === "rejected" && (
						<p role="alert">
							Not sent. Review the latest conversation and mode before trying
							again.
						</p>
					)}
					<form
						onSubmit={(event) => {
							event.preventDefault();
							submit(draft);
						}}
					>
						<textarea
							aria-label="Message"
							placeholder={`Message ${chat.agent}…`}
							value={draft}
							maxLength={10000}
							readOnly={waiting && connected}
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
									{unavailable && (
										<option value={chat.modes.currentModeId} disabled>
											Mode unavailable
										</option>
									)}{" "}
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
								<button
									type="submit"
									disabled={!idle || !!unavailable || !draft.trim()}
								>
									{waiting && connected ? "Sending…" : "Send ↑"}
								</button>
							)}
						</div>
					</form>
					<code>{chat.workspace}</code>
				</footer>
			</main>
		</Conversation>
	);
}
function Conversation({
	chat,
	submit,
	children,
}: {
	chat: Chat;
	submit: (text: string) => void;
	children: React.ReactNode;
}) {
	const running = chat.status === "Streaming";
	const runtime = useExternalStoreRuntime({
		messages: chat.messages,
		convertMessage,
		isRunning: running,
		onNew: async (message) => {
			const part = message.content[0];
			if (part?.type === "text") submit(part.text);
		},
	});
	return (
		<AssistantRuntimeProvider runtime={runtime}>
			{children}
		</AssistantRuntimeProvider>
	);
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
