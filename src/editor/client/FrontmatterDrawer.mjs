import React, { useMemo, useRef, useState } from "react";
import { SlidersHorizontalIcon, XIcon } from "@phosphor-icons/react";
import { GROWTH_STAGES, calendarDay } from "../source/frontmatter.mjs";
import { SideDrawer } from "./side-drawer.mjs";
import { suggestTopics, todayISO } from "./frontmatter-fields.mjs";

const h = React.createElement;
// The site's own growth icons (src/icons), inline so the dock also loads under Node tests.
const STAGE_ICONS = {
	seedling: '<svg fill="none" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMinYMin meet" viewBox="0 0 25 25" ><path d="M12.21 16.47A12.63 12.63 0 00.81 7.31a.3.3 0 00-.31.33 11.67 11.67 0 0012 10h.06a11.67 11.67 0 0012-10 .3.3 0 00-.31-.33 12.63 12.63 0 00-11.4 9.16.3.3 0 01-.64 0z" fill="var(--color-sea-blue)" /><path fill="none" d="M0 0h25v25H0z" /></svg>',
	budding: '<svg fill="none" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMinYMin meet" viewBox="0 0 25 25"><path fill="var(--color-sea-blue)" d="M12.79 18.34a.41.41 0 01-.59 0c-4-4.22-4-12.11 0-16.32a.4.4 0 01.59 0c4.06 4.21 4.06 12.1 0 16.32z" /><path fill="var(--color-sea-blue)" d="M12.21 21.89a12.63 12.63 0 00-11.4-9.16.3.3 0 00-.31.33 11.67 11.67 0 0012 10h.06a11.67 11.67 0 0012-10 .3.3 0 00-.31-.33 12.63 12.63 0 00-11.4 9.16.3.3 0 01-.64 0z" /><path fill="none" d="M0 0h25v25H0z" /></svg>',
	evergreen: '<svg fill="none" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMinYMin meet" viewBox="0 0 25 25"><path fill="var(--color-sea-blue)" d="M12.76 15.45a.36.36 0 01-.52 0c-3.59-3.74-3.6-10.73 0-14.45a.36.36 0 01.52 0c3.59 3.72 3.6 10.71 0 14.45z"/><path fill="var(--color-sea-blue)" d="M12.25 18.61a11.21 11.21 0 00-10.12-8.13.26.26 0 00-.27.29 10.36 10.36 0 0010.61 8.91h.06a10.36 10.36 0 0010.61-8.91.26.26 0 00-.27-.29 11.21 11.21 0 00-10.12 8.13.26.26 0 01-.5 0z"/><path fill="var(--color-sea-blue)" d="M24.17 24.1a.33.33 0 00.32-.42 6.21 6.21 0 00-6-4.22 6.3 6.3 0 00-5.7 3.44.32.32 0 01-.58 0 6.3 6.3 0 00-5.7-3.44 6.21 6.21 0 00-6 4.22.33.33 0 00.32.42H12.5z"/><path fill="none" d="M0 0h25v25H0z"/></svg>',
};
const STAGE_LABELS = { seedling: "Seedling", budding: "Budding", evergreen: "Evergreen" };

export function FrontmatterButton({ open, onToggle, buttonRef }) {
	return h("button", { type: "button", ref: buttonRef,
		className: `editor-dock-tool-button${open ? " is-open" : ""}`,
		"aria-controls": "editor-frontmatter-drawer", "aria-expanded": open,
		"aria-label": "Frontmatter", onClick: onToggle },
	h(SlidersHorizontalIcon, { size: 18, "aria-hidden": "true" }),
	h("span", { className: "editor-dock-tooltip", "aria-hidden": "true" }, "Frontmatter"));
}

function Switch({ id, checked, onChange, label, hint }) {
	return h("div", { className: "editor-fm-row" },
		h("label", { className: "editor-fm-row-text", htmlFor: id },
			h("span", { className: "editor-fm-row-label" }, label),
			hint && h("span", { className: "editor-fm-hint" }, hint)),
		h("button", { id, type: "button", role: "switch", "aria-checked": checked,
			className: "editor-fm-switch", onClick: () => onChange(!checked) },
		h("span", { className: "editor-fm-switch-thumb", "aria-hidden": "true" })));
}

function Section({ title, children, id }) {
	return h("section", { className: "editor-fm-section", "aria-labelledby": title ? id : undefined },
		title && h("h3", { id, className: "editor-fm-section-title" }, title), children);
}

function GrowthStagePicker({ value, onChange }) {
	const refs = useRef({});
	function key(event) {
		const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
		if (!step) return;
		event.preventDefault();
		const index = (Math.max(0, GROWTH_STAGES.indexOf(value)) + step + GROWTH_STAGES.length) % GROWTH_STAGES.length;
		onChange(GROWTH_STAGES[index]);
		refs.current[GROWTH_STAGES[index]]?.focus();
	}
	return h("div", { className: "editor-fm-stages", role: "radiogroup", "aria-labelledby": "editor-fm-stage-title",
		onKeyDown: key },
	GROWTH_STAGES.map((stage) => {
		const checked = value === stage;
		return h("button", { key: stage, type: "button", role: "radio", "aria-checked": checked,
			tabIndex: checked || (!GROWTH_STAGES.includes(value) && stage === "seedling") ? 0 : -1,
			ref: (element) => { refs.current[stage] = element; },
			className: "editor-fm-stage", onClick: () => onChange(stage) },
		h("span", { className: "editor-fm-stage-icon", "aria-hidden": "true",
			dangerouslySetInnerHTML: { __html: STAGE_ICONS[stage] } }),
		h("span", null, STAGE_LABELS[stage]));
	}));
}

function TopicEditor({ topics, known, onChange }) {
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const [listOpen, setListOpen] = useState(false);
	const inputRef = useRef(null);
	const suggestions = useMemo(() => suggestTopics(query, known, topics), [query, known, topics]);
	const trimmed = query.trim();
	const exact = known.find(({ name }) => name.toLowerCase() === trimmed.toLowerCase());
	const alreadyChosen = topics.some((topic) => topic.toLowerCase() === trimmed.toLowerCase());
	const offerNew = trimmed && !exact && !alreadyChosen;
	const options = [...suggestions.map(({ name, count }) => ({ name, count })),
		...(offerNew ? [{ name: trimmed, isNew: true }] : [])];
	// The list opens as you type (or on ↓) and closes after a pick, so it never sits over the dates.
	const showList = listOpen && options.length > 0;
	const current = Math.min(active, options.length - 1);

	function add(name) {
		const clean = name.trim();
		if (!clean || topics.some((topic) => topic.toLowerCase() === clean.toLowerCase())) { setQuery(""); return; }
		onChange([...topics, clean]);
		setQuery("");
		setActive(0);
		setListOpen(false);
	}
	function remove(name) {
		onChange(topics.filter((topic) => topic !== name));
		inputRef.current?.focus();
	}
	function key(event) {
		if (event.key === "ArrowDown" && !showList) { event.preventDefault(); setListOpen(true); setActive(0); }
		else if (event.key === "ArrowDown" && options.length) { event.preventDefault(); setActive((current + 1) % options.length); }
		else if (event.key === "ArrowUp" && options.length) {
			event.preventDefault(); setActive((current - 1 + options.length) % options.length);
		} else if (event.key === "Enter" || (event.key === "," && trimmed) || (event.key === "Tab" && trimmed && showList)) {
			event.preventDefault();
			if (showList && options[current]) add(options[current].name);
			else if (trimmed) add(exact?.name ?? trimmed);
		} else if (event.key === "Backspace" && !query && topics.length) {
			event.preventDefault(); onChange(topics.slice(0, -1));
		} else if (event.key === "Escape" && (query || showList)) {
			// Clear the query before Escape reaches the drawer and closes it.
			event.preventDefault(); event.stopPropagation(); setQuery(""); setListOpen(false);
		}
	}
	return h("div", { className: "editor-fm-topics" },
		h("div", { className: "editor-fm-chips", onPointerDown: (event) => {
			if (event.target === event.currentTarget) { event.preventDefault(); inputRef.current?.focus(); }
		} },
		topics.map((topic) => h("span", { key: topic, className: "editor-fm-chip" },
			h("span", null, topic),
			h("button", { type: "button", "aria-label": `Remove ${topic}`, onClick: () => remove(topic) },
				h(XIcon, { size: 11, weight: "bold", "aria-hidden": "true" })))),
		h("input", { ref: inputRef, type: "text", value: query, className: "editor-fm-topic-input",
			placeholder: topics.length ? "Add topic" : "Add a topic", "aria-label": "Add topic",
			role: "combobox", "aria-expanded": Boolean(showList), "aria-controls": "editor-fm-topic-options",
			"aria-autocomplete": "list",
			"aria-activedescendant": showList ? `editor-fm-topic-option-${current}` : undefined,
			onChange: (event) => { setQuery(event.target.value); setActive(0); setListOpen(Boolean(event.target.value.trim())); },
			onBlur: () => setListOpen(false), onKeyDown: key })),
	showList && h("ul", { id: "editor-fm-topic-options", className: "editor-fm-options", role: "listbox",
		"aria-label": "Topic suggestions" },
	options.map((option, index) => h("li", { key: `${option.isNew ? "new:" : ""}${option.name}`,
		id: `editor-fm-topic-option-${index}`, role: "option", "aria-selected": index === current,
		className: `editor-fm-option${index === current ? " is-active" : ""}${option.isNew ? " is-new" : ""}`,
		// Keep focus in the input so typing can continue after a pick.
		onPointerDown: (event) => { event.preventDefault(); add(option.name); },
		onPointerEnter: () => setActive(index) },
	option.isNew
		? h(React.Fragment, null, "Add ", h("strong", null, `“${option.name}”`), " as a new topic")
		: h(React.Fragment, null, h("span", null, option.name),
			h("span", { className: "editor-fm-option-count" }, option.count))))));
}

function DateField({ id, label, value, onChange, today, withToday = false }) {
	const day = calendarDay(value) ?? "";
	const isToday = day === today;
	return h("div", { className: "editor-fm-date" },
		h("label", { htmlFor: id }, label),
		h("input", { id, type: "date", value: day, required: true,
			onChange: (event) => { if (event.target.value) onChange(event.target.value); } }),
		withToday ? h("button", { type: "button", className: "editor-fm-today", disabled: isToday,
			"aria-label": `Set ${label.toLowerCase()} to today`, onClick: () => onChange(today) },
		isToday ? "Today" : "Set to today") : h("span", { "aria-hidden": "true" }));
}

/**
 * The frontmatter drawer: the publishing fields the editor can safely change
 * (draft, growth stage, topics, dates, table of contents). Title and
 * description stay editable in place on the page. Each change patches only its
 * own YAML value and saves with the prose.
 */
export function FrontmatterDrawer({ open, panelRef, onClose, values, collection, knownTopics = [], onChange, readOnly = false }) {
	const today = todayISO();
	const topics = Array.isArray(values.topics) ? values.topics : [];
	const draft = values.draft === true;
	return h(SideDrawer, { id: "editor-frontmatter-drawer", open, label: "Frontmatter", onClose, panelRef,
		className: "editor-frontmatter-drawer",
		header: h("span", { className: "editor-drawer-title" }, "Frontmatter") },
	readOnly && h("p", { className: "editor-fm-readonly", role: "note" },
		"Read-only here: another tab is writing this document."),
	// A disabled fieldset disables every control inside, so a read-only tab can look but not change.
	h("fieldset", { className: "editor-fm", disabled: readOnly },
		h(Section, null,
			h(Switch, { id: "editor-fm-draft", label: "Draft", checked: draft,
				hint: draft ? "Hidden from the published site" : "Published on the site",
				onChange: (next) => onChange("draft", next ? true : null) })),
		h(Section, { title: "Growth stage", id: "editor-fm-stage-title" },
			h(GrowthStagePicker, { value: values.growthStage, onChange: (next) => onChange("growthStage", next) })),
		h(Section, { title: "Topics", id: "editor-fm-topics-title" },
			h(TopicEditor, { topics, known: knownTopics, onChange: (next) => onChange("topics", next) })),
		h(Section, { title: "Dates", id: "editor-fm-dates-title" }, h("div", { className: "editor-fm-dates" },
			values.startDate != null && h(DateField, { id: "editor-fm-start", label: "Planted", value: values.startDate, today,
				onChange: (next) => onChange("startDate", next) }),
			values.updated != null && h(DateField, { id: "editor-fm-updated", label: "Last tended", value: values.updated, today, withToday: true,
				onChange: (next) => onChange("updated", next) }))),
		collection !== "talks" && h(Section, null,
			h(Switch, { id: "editor-fm-toc", label: "Table of contents", checked: values.toc === true,
				hint: "Show a contents sidebar beside the writing",
				onChange: (next) => onChange("toc", next ? true : null) }))));
}
