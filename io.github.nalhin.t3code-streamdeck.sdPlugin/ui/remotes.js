const list = document.getElementById("remotes");
const form = document.getElementById("pair");
const link = document.getElementById("link");
const submit = document.getElementById("submit");
const message = document.getElementById("message");
const refreshIntervalMs = 2000;
let shownRemotes = "";

function createRow(remote, send) {
	const row = document.createElement("li");
	const name = document.createElement("div");
	const details = document.createElement("small");
	const remove = document.createElement("button");
	name.textContent = remote.label;
	details.textContent = `${remote.status} · ${remote.host}`;
	name.append(details);
	remove.type = "button";
	remove.textContent = "Remove";
	remove.addEventListener("click", () => send({ event: "remove", environmentId: remote.environmentId }));
	row.append(name, remove);
	return row;
}

// Stream Deck calls this global once the panel has loaded.
window.connectElgatoStreamDeckSocket = (port, uuid, registerEvent, _info, actionInfo) => {
	const { action } = JSON.parse(actionInfo);
	const socket = new WebSocket(`ws://127.0.0.1:${port}`);
	const send = (payload) => socket.send(JSON.stringify({ event: "sendToPlugin", action, context: uuid, payload }));

	socket.addEventListener("open", () => {
		socket.send(JSON.stringify({ event: registerEvent, uuid }));
		send({ event: "list" });
		setInterval(() => send({ event: "list" }), refreshIntervalMs);
	});

	socket.addEventListener("message", ({ data }) => {
		const { event, payload } = JSON.parse(data);
		if (event !== "sendToPropertyInspector") return;
		const remotes = JSON.stringify(payload.remotes);
		if (remotes !== shownRemotes) {
			shownRemotes = remotes;
			list.replaceChildren(...payload.remotes.map((remote) => createRow(remote, send)));
		}
		if (payload.message === null) return;
		message.textContent = payload.message;
		submit.disabled = false;
		if (payload.message === "Paired") link.value = "";
	});

	form.addEventListener("submit", (event) => {
		event.preventDefault();
		submit.disabled = true;
		message.textContent = "Pairing…";
		send({ event: "pair", link: link.value });
	});
};
