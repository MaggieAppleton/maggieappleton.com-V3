// Grounds talk transcripts while editing: each slide block wears a badge, the
// block shown in the slide frame is framed, and a slim bar gives the position
// in the talk with a jump list. Everything here is editor chrome: labels live
// in data attributes drawn by CSS pseudo-elements, and the bar sits outside
// the article, so none of it can reach the MDX source.

const LABEL = "editorSlideLabel";
const ACTIVE = "data-editor-slide-active";
// A pinned caret slide gives way once the page has clearly scrolled elsewhere.
const PIN_RELEASE_FRACTION = 0.6;
const PREVIEW_WORDS = 16;

/** "Slide 14" or "Slide 14 · step 2" for a transcript block. Numbers count from 1. */
export function slideLabel(step) {
	const number = Number(step.dataset.slide) + 1;
	const fragment = Number(step.dataset.fragment);
	return Number.isInteger(fragment) && fragment >= 0 ? `Slide ${number} · step ${fragment + 1}` : `Slide ${number}`;
}

/** The first few words of a block's transcript, for the jump list. */
export function slidePreview(step, words = PREVIEW_WORDS) {
	const text = (step.textContent ?? "").replace(/\s+/gu, " ").trim();
	if (!text) return "No transcript yet";
	const parts = text.split(" ");
	return parts.length > words ? `${parts.slice(0, words).join(" ")}…` : text;
}

const stepsOf = (section) => [...section.querySelectorAll(".scrolly-text [data-slide]")];

function scrollStep(steps) {
	let next = steps[0];
	for (const step of steps) if (step.getBoundingClientRect().top <= innerHeight * 0.5) next = step;
	return next;
}

function button(className, label, text) {
	const element = document.createElement("button");
	element.type = "button";
	element.className = className;
	if (label) element.setAttribute("aria-label", label);
	if (text) element.textContent = text;
	return element;
}

/** Attach the talk position bar and slide badges to an editor article. Returns a cleanup. */
export function mountTalkNavigator(article) {
	const reported = new WeakMap(); // section -> step the slide frame last reported showing
	const watched = new WeakSet();
	let sections = [];
	let pin = null; // { step, section, scrollY }
	let active = null;
	let frame = 0;
	let open = false;

	const bar = document.createElement("nav");
	bar.className = "editor-talk-bar";
	bar.setAttribute("aria-label", "Talk position");
	bar.hidden = true;
	const previous = button("editor-talk-bar-step", "Previous slide", "‹");
	const position = button("editor-talk-bar-position");
	position.setAttribute("aria-haspopup", "dialog");
	position.setAttribute("aria-expanded", "false");
	position.title = "Jump to a slide";
	const next = button("editor-talk-bar-step", "Next slide", "›");
	const popover = document.createElement("div");
	popover.className = "editor-talk-bar-popover";
	popover.setAttribute("role", "dialog");
	popover.setAttribute("aria-label", "Jump to slide");
	popover.hidden = true;
	const filter = document.createElement("input");
	filter.type = "search";
	filter.className = "editor-talk-bar-filter";
	filter.placeholder = "Slide number or words";
	filter.setAttribute("aria-label", "Find a slide");
	const list = document.createElement("ol");
	list.className = "editor-talk-bar-list";
	popover.append(filter, list);
	bar.append(previous, position, next, popover);
	document.body.append(bar);

	const editorBody = () => article.querySelector(".editor-body");

	function refresh() {
		sections = [...article.querySelectorAll(".editor-body .scrolly-section")];
		for (const section of sections) {
			for (const step of stepsOf(section)) {
				const label = slideLabel(step);
				if (step.dataset[LABEL] !== label) step.dataset[LABEL] = label;
			}
			if (!watched.has(section)) {
				watched.add(section);
				section.addEventListener("talk:active", (event) => {
					reported.set(section, event.detail?.step ?? null);
					schedule();
				});
			}
		}
	}

	const revealActive = (section) => section.hasAttribute("data-reveal-src") && reported.get(section)
		&& section.querySelector(".scrolly-images")?.offsetParent !== null;

	function currentSection() {
		if (pin?.section.isConnected) return pin.section;
		let found = null;
		for (const section of sections) {
			const rect = section.getBoundingClientRect();
			if (rect.top <= innerHeight * 0.5 && rect.bottom > 0) found = section;
		}
		return found;
	}

	function activeStep(section) {
		if (revealActive(section)) {
			const step = reported.get(section);
			if (step?.isConnected) return step;
		}
		if (pin?.section === section) return pin.step;
		return scrollStep(stepsOf(section));
	}

	// Image-only talks have no slide frame to ask, so show the pinned image here.
	function showImage(section, step) {
		if (section.hasAttribute("data-reveal-src")) return;
		const index = step.dataset.slide;
		section.querySelectorAll(".scrolly-img").forEach((image) =>
			image.classList.toggle("active", image.dataset.imgIndex === index));
	}

	function setPin(step) {
		const section = step?.closest(".scrolly-section") ?? null;
		if (pin?.step === step) return;
		const before = pin?.section;
		pin = step && section ? { step, section, scrollY } : null;
		if (before && before !== section) before.dispatchEvent(new CustomEvent("talk:pin", { detail: { step: null } }));
		if (pin) {
			section.dispatchEvent(new CustomEvent("talk:pin", { detail: { step } }));
			showImage(section, step);
		}
		schedule();
	}

	function placeBar(section) {
		const panel = section.querySelector(".scrolly-images");
		const stack = section.querySelector(".image-stack");
		const height = bar.offsetHeight || 34;
		if (panel && stack && panel.offsetParent !== null) {
			const rect = stack.getBoundingClientRect();
			bar.dataset.placement = "frame";
			bar.style.left = `${rect.left + rect.width / 2}px`;
			// Keep clear of the dev toolbar along the bottom edge.
			bar.style.top = `${Math.max(8, Math.min(rect.bottom + 14, innerHeight - height - 64))}px`;
			bar.style.bottom = "";
		} else {
			bar.dataset.placement = "corner";
			bar.style.left = "";
			bar.style.top = "";
		}
		const below = innerHeight - bar.getBoundingClientRect().bottom;
		popover.dataset.direction = below < 240 ? "up" : "down";
	}

	function render() {
		frame = 0;
		const section = currentSection();
		const step = section ? activeStep(section) : null;
		if (active !== step) {
			active?.removeAttribute(ACTIVE);
			step?.setAttribute(ACTIVE, "");
			active = step;
		}
		if (!section || !step) {
			bar.hidden = true;
			closeList();
			return;
		}
		const steps = stepsOf(section);
		const index = steps.indexOf(step);
		bar.hidden = false;
		bar.dataset.index = String(index);
		position.replaceChildren();
		const number = document.createElement("strong");
		number.textContent = String(Number(step.dataset.slide) + 1);
		const total = document.createElement("span");
		total.className = "editor-talk-bar-total";
		total.textContent = ` / ${steps.length}`;
		position.append("Slide ", number, total);
		const fragment = Number(step.dataset.fragment);
		if (fragment >= 0) {
			const detail = document.createElement("span");
			detail.className = "editor-talk-bar-detail";
			detail.textContent = ` · step ${fragment + 1}`;
			position.append(detail);
		}
		position.setAttribute("aria-label", `${slideLabel(step)} of ${steps.length}. Jump to a slide`);
		previous.disabled = index <= 0;
		next.disabled = index >= steps.length - 1;
		placeBar(section);
		if (open) markCurrent();
	}

	function schedule() { if (!frame) frame = requestAnimationFrame(render); }

	function caretStep() {
		const selection = getSelection();
		const body = editorBody();
		const node = selection?.anchorNode;
		if (!node || !body?.contains(node)) return undefined;
		const element = node.nodeType === 1 ? node : node.parentElement;
		return element?.closest(".scrolly-text [data-slide]") ?? null;
	}

	function onSelection() {
		const step = caretStep();
		if (step === undefined) return; // The selection is outside the article body.
		if (step) setPin(step);
		else if (pin) setPin(null);
	}

	function onScroll() {
		if (pin) {
			const rect = pin.step.getBoundingClientRect();
			if (Math.abs(scrollY - pin.scrollY) > innerHeight * PIN_RELEASE_FRACTION
				|| rect.bottom < 0 || rect.top > innerHeight) setPin(null);
		}
		schedule();
	}

	// A deliberate scroll gesture means the reader wants the frame to follow the page.
	function onGesture(event) {
		if (pin && !bar.contains(event.target)) setPin(null);
	}

	function jump(step) {
		if (!step) return;
		const body = editorBody();
		const target = step.querySelector("p, li, h2, h3, blockquote") ?? step;
		const top = target.getBoundingClientRect().top;
		window.scrollTo({ top: scrollY + top - innerHeight * 0.35, behavior: "instant" });
		body?.focus({ preventScroll: true });
		const range = document.createRange();
		range.selectNodeContents(target);
		range.collapse(true);
		const selection = getSelection();
		selection.removeAllRanges();
		selection.addRange(range);
		document.dispatchEvent(new Event("selectionchange"));
		pin = null;
		setPin(step);
	}

	function stepBy(offset) {
		const section = currentSection();
		if (!section || !active) return;
		const steps = stepsOf(section);
		jump(steps[steps.indexOf(active) + offset]);
	}

	function markCurrent() {
		for (const item of list.children) {
			const current = item.stepElement === active;
			item.querySelector("button").toggleAttribute("aria-current", current);
		}
	}

	function fillList() {
		const section = currentSection();
		list.replaceChildren();
		if (!section) return;
		const query = filter.value.trim().toLowerCase();
		for (const step of stepsOf(section)) {
			const number = String(Number(step.dataset.slide) + 1);
			const preview = slidePreview(step);
			if (query && !(/^\d+$/u.test(query) ? number.startsWith(query) : preview.toLowerCase().includes(query))) continue;
			const item = document.createElement("li");
			item.stepElement = step;
			const choice = button("editor-talk-bar-choice");
			const label = document.createElement("span");
			label.className = "editor-talk-bar-choice-number";
			const fragment = Number(step.dataset.fragment);
			label.textContent = number;
			const text = document.createElement("span");
			text.className = "editor-talk-bar-choice-text";
			if (fragment >= 0) {
				const detail = document.createElement("span");
				detail.className = "editor-talk-bar-choice-step";
				detail.textContent = `step ${fragment + 1}`;
				text.append(detail, " ");
			}
			text.append(preview);
			choice.append(label, text);
			choice.setAttribute("aria-label", `${slideLabel(step)}: ${preview}`);
			choice.addEventListener("click", () => { closeList(); jump(step); });
			item.append(choice);
			list.append(item);
		}
		markCurrent();
	}

	function openList() {
		open = true;
		popover.hidden = false;
		position.setAttribute("aria-expanded", "true");
		filter.value = "";
		fillList();
		list.querySelector("[aria-current]")?.scrollIntoView({ block: "center" });
		filter.focus({ preventScroll: true });
	}

	function closeList(restoreFocus = false) {
		if (!open) return;
		open = false;
		popover.hidden = true;
		position.setAttribute("aria-expanded", "false");
		if (restoreFocus) position.focus({ preventScroll: true });
	}

	// Keep the caret where it is while the bar's buttons are pressed.
	bar.addEventListener("mousedown", (event) => {
		if (event.target !== filter) event.preventDefault();
	});
	previous.addEventListener("click", () => stepBy(-1));
	next.addEventListener("click", () => stepBy(1));
	position.addEventListener("click", () => (open ? closeList() : openList()));
	filter.addEventListener("input", fillList);
	filter.addEventListener("keydown", (event) => {
		if (event.key === "Enter") {
			event.preventDefault();
			const first = list.querySelector("button");
			if (first) first.click();
		} else if (event.key === "ArrowDown") {
			event.preventDefault();
			list.querySelector("button")?.focus();
		}
	});
	popover.addEventListener("keydown", (event) => {
		if (event.key === "Escape") { event.preventDefault(); closeList(true); }
		if (event.target.closest?.(".editor-talk-bar-choice") && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
			event.preventDefault();
			const item = event.target.closest("li");
			const sibling = event.key === "ArrowDown" ? item.nextElementSibling : item.previousElementSibling;
			if (sibling) sibling.querySelector("button").focus();
			else if (event.key === "ArrowUp") filter.focus();
		}
	});
	const onDocumentPointer = (event) => { if (open && !bar.contains(event.target)) closeList(); };

	let refreshFrame = 0;
	const observer = new MutationObserver(() => {
		if (refreshFrame) return;
		refreshFrame = requestAnimationFrame(() => { refreshFrame = 0; refresh(); schedule(); });
	});
	observer.observe(article, { childList: true, subtree: true });
	document.addEventListener("selectionchange", onSelection);
	document.addEventListener("pointerdown", onDocumentPointer, true);
	window.addEventListener("scroll", onScroll, { passive: true });
	window.addEventListener("wheel", onGesture, { passive: true });
	window.addEventListener("touchmove", onGesture, { passive: true });
	window.addEventListener("resize", schedule);
	document.addEventListener("transitionend", schedule);
	refresh();
	schedule();

	return () => {
		observer.disconnect();
		cancelAnimationFrame(frame);
		cancelAnimationFrame(refreshFrame);
		document.removeEventListener("selectionchange", onSelection);
		document.removeEventListener("pointerdown", onDocumentPointer, true);
		window.removeEventListener("scroll", onScroll);
		window.removeEventListener("wheel", onGesture);
		window.removeEventListener("touchmove", onGesture);
		window.removeEventListener("resize", schedule);
		document.removeEventListener("transitionend", schedule);
		active?.removeAttribute(ACTIVE);
		bar.remove();
	};
}
