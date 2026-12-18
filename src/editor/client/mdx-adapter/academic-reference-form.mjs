import React, { createContext, useEffect, useRef, useState } from "react";
import { ArrowSquareOutIcon, MagicWandIcon, SpinnerGapIcon, TextTIcon, TrashIcon } from "@phosphor-icons/react";
import {
	collapseWhitespace,
	httpUrl,
	normalizeAcademicInput,
	suggestAcademicLabel,
	validateAcademicFields,
} from "../../source/academic-reference.mjs";
import { AcademicCapIcon } from "./academic-reference-node.mjs";

const h = React.createElement;

/** Provides a DOI/URL lookup, (url, { signal }) => metadata, for "Fetch details". */
export const AcademicLookupContext = createContext(null);

const EMPTY = { label: "", title: "", authors: "", year: "", href: "", abstract: "" };

function looksLookupable(value) {
	return Boolean(normalizeAcademicInput(value));
}

/**
 * The citation form shared by the article inspector and Assist's citation
 * finder. It edits display values; callers merge them into raw source.
 */
export function AcademicReferenceForm({
	initial, mode = "edit", heading, submitLabel, lookup = null, onSubmit, onCancel,
	onUnwrap = null, onDelete = null, idPrefix = "academic-reference",
}) {
	const [fields, setFields] = useState(() => ({ ...EMPTY, ...initial }));
	const [errors, setErrors] = useState({});
	const [lookupState, setLookupState] = useState({ status: "idle" });
	// A new citation's label follows authors and year until the writer types one.
	const labelTouched = useRef(Boolean(collapseWhitespace(initial?.label)));
	const lookupAbort = useRef(null);
	const firstField = useRef(null);
	useEffect(() => () => lookupAbort.current?.abort(), []);
	useEffect(() => { firstField.current?.focus({ preventScroll: true }); }, []);

	function update(name, value) {
		setFields((current) => {
			const next = { ...current, [name]: value };
			if (name === "label") labelTouched.current = Boolean(value.trim());
			if (!labelTouched.current && (name === "authors" || name === "year")) {
				next.label = suggestAcademicLabel({ authors: next.authors, year: next.year });
			}
			return next;
		});
		if (errors[name]) setErrors((current) => ({ ...current, [name]: undefined }));
	}

	async function fetchDetails() {
		const target = normalizeAcademicInput(fields.href);
		if (!target || !lookup) return;
		lookupAbort.current?.abort();
		const controller = new AbortController();
		lookupAbort.current = controller;
		setLookupState({ status: "loading" });
		try {
			const result = await lookup(target, { signal: controller.signal });
			if (controller.signal.aborted) return;
			setFields((current) => {
				const next = { ...current, href: current.href.trim() === target ? current.href : target };
				for (const name of ["title", "authors", "year", "abstract"]) {
					if (collapseWhitespace(result?.[name])) next[name] = collapseWhitespace(result[name]);
				}
				if (!labelTouched.current) {
					next.label = suggestAcademicLabel({ authorList: result?.authorList, authors: next.authors, year: next.year });
				}
				return next;
			});
			setErrors({});
			setLookupState({ status: "done" });
		} catch (error) {
			if (controller.signal.aborted) return;
			setLookupState({ status: "error", message: error?.message || "Couldn't fetch details for that link" });
		}
	}

	function submit(event) {
		event.preventDefault();
		event.stopPropagation();
		const normalized = { ...fields, href: normalizeAcademicInput(fields.href) ?? fields.href };
		const found = validateAcademicFields(normalized);
		if (Object.keys(found).length) {
			setErrors(found);
			return;
		}
		onSubmit(Object.fromEntries(Object.entries(normalized).map(([name, value]) => [name, collapseWhitespace(value)])));
	}

	const field = (name, label, props = {}, multiline = false) => {
		const id = `${idPrefix}-${name}`;
		return h("div", { className: "academic-form-field", "data-field": name },
			h("label", { htmlFor: id }, label, props.optional && h("span", { className: "academic-form-optional" }, "Optional")),
			h(multiline ? "textarea" : "input", {
				id, name, value: fields[name], ref: props.first ? firstField : undefined,
				"aria-invalid": Boolean(errors[name]) || undefined,
				"aria-describedby": errors[name] ? `${id}-error` : undefined,
				onChange: (event) => update(name, event.target.value),
				onKeyDown: multiline ? (event) => {
					if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit(event);
				} : undefined,
				...(multiline ? { rows: 3 } : { type: "text" }),
				placeholder: props.placeholder, inputMode: props.inputMode, spellCheck: props.spellCheck,
				autoComplete: "off",
			}),
			errors[name] && h("p", { id: `${id}-error`, className: "academic-form-error" }, errors[name]));
	};

	const href = httpUrl(fields.href);
	const canLookup = Boolean(lookup) && looksLookupable(fields.href);
	return h("form", {
		className: "academic-form", "data-mode": mode, noValidate: true, onSubmit: submit,
		onKeyDown: (event) => {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				onCancel?.();
			}
		},
	},
	heading !== null && h("div", { className: "academic-form-heading" },
		h("span", { className: "academic-form-heading-icon" }, h(AcademicCapIcon, { size: 18 })),
		h("span", null, heading ?? (mode === "edit" ? "Edit citation" : "Add citation")),
		href && mode === "edit" && h("a", { className: "academic-form-open", href, target: "_blank", rel: "noreferrer",
			title: "Open paper in a new tab", "aria-label": "Open paper in a new tab" },
		h(ArrowSquareOutIcon, { size: 16, "aria-hidden": true }))),
	field("label", "Inline text", { first: true, placeholder: "Esterman and Rothlein, 2019" }),
	h("div", { className: "academic-form-field academic-form-link", "data-field": "href" },
		h("label", { htmlFor: `${idPrefix}-href` }, "Link or DOI"),
		h("div", { className: "academic-form-link-row" },
			h("input", { id: `${idPrefix}-href`, name: "href", type: "text", inputMode: "url", value: fields.href,
				placeholder: "https://doi.org/10.…", autoComplete: "off", spellCheck: false,
				"aria-invalid": Boolean(errors.href) || undefined,
				"aria-describedby": errors.href ? `${idPrefix}-href-error` : undefined,
				onChange: (event) => update("href", event.target.value),
				onPaste: (event) => {
					// A pasted DOI or paper link fills in its details straight away when it can.
					const pasted = event.clipboardData?.getData("text") ?? "";
					if (lookup && !collapseWhitespace(fields.title) && looksLookupable(pasted)) {
						event.preventDefault();
						update("href", pasted.trim());
						queueMicrotask(() => document.getElementById(`${idPrefix}-fetch`)?.click());
					}
				} }),
			lookup && h("button", { id: `${idPrefix}-fetch`, type: "button", className: "academic-form-fetch",
				disabled: !canLookup || lookupState.status === "loading", onClick: fetchDetails,
				"aria-busy": lookupState.status === "loading",
				title: "Fill in the title, authors, year and abstract from this link" },
			h(lookupState.status === "loading" ? SpinnerGapIcon : MagicWandIcon, { size: 15, "aria-hidden": true,
				className: lookupState.status === "loading" ? "academic-form-spinner" : undefined }),
			lookupState.status === "loading" ? "Fetching…" : "Fetch details")),
		errors.href && h("p", { id: `${idPrefix}-href-error`, className: "academic-form-error" }, errors.href),
		lookupState.status === "error" && h("p", { className: "academic-form-error", role: "alert" }, lookupState.message),
		lookupState.status === "done" && h("p", { className: "academic-form-note", role: "status" }, "Details filled in. Check them before saving.")),
	field("title", "Title", { placeholder: "Models of sustained attention" }),
	h("div", { className: "academic-form-row" },
		field("authors", "Authors", { placeholder: "Michael Esterman and David Rothlein" }),
		field("year", "Year", { placeholder: "2019", inputMode: "numeric" })),
	field("abstract", "Abstract", { optional: true, placeholder: "Shown in the hover card" }, true),
	h("div", { className: "academic-form-actions" },
		(onUnwrap || onDelete) && h("div", { className: "academic-form-remove", role: "group", "aria-label": "Remove citation" },
			onUnwrap && h("button", { type: "button", className: "academic-form-secondary", onClick: onUnwrap,
				title: "Remove the citation and keep its inline text" },
			h(TextTIcon, { size: 15, "aria-hidden": true }), "Keep as text"),
			onDelete && h("button", { type: "button", className: "academic-form-secondary academic-form-danger", onClick: onDelete,
				title: "Delete the citation and its inline text" },
			h(TrashIcon, { size: 15, "aria-hidden": true }), "Delete")),
		h("div", { className: "academic-form-submit" },
			h("button", { type: "button", className: "academic-form-secondary", onClick: onCancel }, "Cancel"),
			h("button", { type: "submit", className: "academic-form-primary" },
				submitLabel ?? (mode === "edit" ? "Save" : "Insert citation")))));
}
