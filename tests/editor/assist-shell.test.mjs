import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { EditorDock } from "../../src/editor/client/editor-dock.mjs";
import { AssistPanel } from "../../src/editor/assist/client/AssistPanel.mjs";
import { getClientTool, getClientTools, registerClientTool } from "../../src/editor/assist/client/tools/index.mjs";

function renderDock({ assistPanelProps } = {}) {
	return renderToStaticMarkup(React.createElement(EditorDock, {
		previewUrl: "/preview",
		state: { status: "Saved" },
		recovery: [],
		discarded: [],
		onRestoreRecovery() {},
		onClearDiscarded() {},
		onAcceptDisk() {},
		onRetry() {},
		sourceForBackup: () => "",
		assistOpen: true,
		onAssistToggle() {},
		assistPanelProps,
	}));
}

test("Assist panel only shows the configured debug switch and reports when it is unavailable", () => {
	const html = renderToStaticMarkup(React.createElement(AssistPanel, {
		open: true,
		config: { tools: { debug: { enabled: true } } },
		status: { tools: { debug: { available: false, reason: "Needs TYPESAFE_API_KEY" } } },
		enabledTools: { debug: true },
		onToggleTool() {},
	}));

	assert.match(html, /Debug/);
	assert.match(html, /role="switch"/);
	assert.match(html, /aria-checked="true"/);
	assert.match(html, /disabled=""/);
	assert.match(html, /Needs TYPESAFE_API_KEY/);
	assert.doesNotMatch(html, /Sentence roles|Repetition|Citation needed|Hedging|Objections|Clichés|Link suggestions/);
});

test("Debug marker appears in the margin with an accessible label", () => {
	const debug = getClientTool("debug");
	const marker = debug.markerPresenter({ id: "debug:test" });
	assert.equal(marker.placement, "margin");
	assert.equal(marker.label, "Colour mention");
	assert.ok(marker.content);
});

test("client tool registry returns registered entries and an unregister function", () => {
	const tool = { id: "shell-test", label: "Shell test", group: "Highlights", level: "document" };
	const unregister = registerClientTool(tool);
	try {
		assert.equal(getClientTool(tool.id), tool);
		assert.ok(getClientTools().includes(tool));
	} finally {
		unregister();
	}
	assert.equal(getClientTool(tool.id), undefined);
});

test("Assist panel renders configured registered tools by group", () => {
	const tool = { id: "research", label: "Research patterns", group: "Highlights", level: "document" };
	const unregister = registerClientTool(tool);
	try {
		const html = renderToStaticMarkup(React.createElement(AssistPanel, {
			open: true,
			config: { tools: { debug: { enabled: false }, research: { enabled: true } } },
			status: { tools: { research: { available: false, reason: "Needs TYPESAFE_API_KEY" } } },
			enabledTools: { research: true },
			onToggleTool() {},
		}));

		assert.match(html, /Highlights/);
		assert.match(html, /Research patterns/);
		assert.match(html, /aria-checked="true"/);
		assert.match(html, /disabled=""/);
		assert.match(html, /Needs TYPESAFE_API_KEY/);
		assert.doesNotMatch(html, /Debug/);
	} finally {
		unregister();
	}
});

test("Assist panel hides debug unless foundation config enables it", () => {
	const html = renderToStaticMarkup(React.createElement(AssistPanel, {
		open: true,
		config: { tools: { debug: { enabled: false } } },
		status: { tools: { debug: { available: true } } },
		enabledTools: {},
		onToggleTool() {},
	}));

	assert.doesNotMatch(html, /Debug/);
});

test("Assist panel stays hidden until the dock opens it", () => {
	const html = renderToStaticMarkup(React.createElement(AssistPanel, {
		open: false,
		config: { tools: { debug: { enabled: true } } },
		status: { tools: { debug: { available: true } } },
		enabledTools: { debug: true },
		onToggleTool() {},
	}));

	assert.equal(html, "");
});

test("Assist panel shows the Sentence roles legend while its switch is on", () => {
	const html = renderToStaticMarkup(React.createElement(AssistPanel, {
		open: true,
		config: { tools: { roles: { enabled: true } } },
		status: { tools: { roles: { available: true } } },
		enabledTools: { roles: true },
		onToggleTool() {},
	}));

	assert.match(html, /Highlights/);
	assert.match(html, /Sentence roles/);
	assert.match(html, /editor-assist-role-legend/);
	assert.match(html, /Claim/);
	assert.match(html, /Framing/);
});

test("Assist panel hides the Sentence roles legend when its switch is off", () => {
	const html = renderToStaticMarkup(React.createElement(AssistPanel, {
		open: true,
		config: { tools: { roles: { enabled: true } } },
		status: { tools: { roles: { available: true } } },
		enabledTools: { roles: false },
		onToggleTool() {},
	}));

	assert.match(html, /Sentence roles/);
	assert.doesNotMatch(html, /editor-assist-role-legend/);
});

test("dock adds the Assist control after a divider and has no Map control", () => {
	const html = renderDock();
	assert.match(html, /class="editor-dock-divider"/);
	assert.match(html, /class="editor-dock-tool-button is-open"[^>]*aria-expanded="true"[^>]*aria-label="Assist"/);
	assert.doesNotMatch(html, /aria-label="Map"/);
});

test("dock renders the open Assist panel inside its existing panel anchor", () => {
	const html = renderDock({ assistPanelProps: {
		config: { tools: { debug: { enabled: true } } },
		status: { tools: { debug: { available: true } } },
		enabledTools: { debug: false },
		onToggleTool() {},
	} });
	assert.match(html, /class="editor-dock"[^>]*><div id="editor-assist-panel"/);
	assert.match(html, /aria-label="Assist tools"/);
});
