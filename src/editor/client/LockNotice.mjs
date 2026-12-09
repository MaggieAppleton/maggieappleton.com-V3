import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import "./lock-notice.css";

const COPY = {
	follower: ["Already open in another tab", "This copy is read-only and won’t update."],
	"taking-over": ["Taking over", "Saving the other tab first…"],
	"handing-off": ["Another tab is taking over", "Saving your writing first…"],
	released: ["Moved to another tab", "This copy is read-only. Your writing carries on in the other tab."],
};

/** Follow a document lock's state in React. */
export function useLockState(lock) {
	const [state, setState] = useState(lock.state);
	useEffect(() => lock.subscribe(setState), [lock]);
	return state;
}

/** Read-only notice for a tab that doesn't hold the document. */
export function LockNotice({ state, onTakeOver }) {
	const copy = COPY[state.mode];
	if (!copy) return null;
	const canTakeOver = state.mode === "follower" || state.mode === "released";
	// Outside the article, which is inert while this tab is read-only.
	return createPortal(React.createElement("div", { className: "editor-lock-notice", role: "alert" },
		React.createElement("strong", null, copy[0]),
		React.createElement("span", null, state.error ?? copy[1]),
		canTakeOver && React.createElement("button", { type: "button", onClick: onTakeOver }, "Take over")), document.body);
}
