// Grounds talk transcripts while editing: each slide block wears a label, and
// the block shown in the slide frame is marked. Labels live in data attributes
// drawn by CSS pseudo-elements, so none of it can reach the MDX source.

const LABEL = "editorSlideLabel";
const ACTIVE = "data-editor-slide-active";
// A pinned caret slide gives way once the page has clearly scrolled elsewhere.
const PIN_RELEASE_FRACTION = 0.6;

/** Whether a transcript block carries a usable `data-slide` index. */
export function hasSlideIndex(step) {
	return /^\d+$/u.test(step?.dataset?.slide ?? "");
}

/** "Slide 14" or "Slide 14 · step 2" for a transcript block, or null when its index is malformed. Numbers count from 1. */
export function slideLabel(step) {
	if (!hasSlideIndex(step)) return null;
	const number = Number(step.dataset.slide) + 1;
	const fragment = Number(step.dataset.fragment);
	return Number.isInteger(fragment) && fragment >= 0 ? `Slide ${number} · step ${fragment + 1}` : `Slide ${number}`;
}

// Malformed indices are left unlabelled and never marked, matching the source
// parser, which doesn't treat them as editable slides.
const stepsOf = (section) => [...section.querySelectorAll(".scrolly-text [data-slide]")].filter(hasSlideIndex);

function scrollStep(steps) {
	let next = steps[0];
	for (const step of steps) if (step.getBoundingClientRect().top <= innerHeight * 0.5) next = step;
	return next;
}

/** Label talk slide blocks and keep the slide frame on the caret's slide. Returns a cleanup. */
export function mountTalkSlides(article) {
	const reported = new WeakMap(); // section -> step the slide frame last reported showing
	const listeners = new Map(); // section -> its talk:active listener
	let sections = [];
	let pin = null; // { step, section, scrollY }
	let active = null;
	let frame = 0;

	function refresh() {
		sections = [...article.querySelectorAll(".editor-body .scrolly-section")];
		for (const section of sections) {
			for (const step of stepsOf(section)) {
				const label = slideLabel(step);
				if (step.dataset[LABEL] !== label) step.dataset[LABEL] = label;
			}
			if (!listeners.has(section)) {
				const listener = (event) => {
					reported.set(section, event.detail?.step ?? null);
					schedule();
				};
				listeners.set(section, listener);
				section.addEventListener("talk:active", listener);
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
			if (step?.isConnected && hasSlideIndex(step)) return step;
		}
		if (pin?.section === section) return pin.step;
		return scrollStep(stepsOf(section));
	}

	// Image-only talks have no slide frame to ask, so the image follows the marked
	// block here: the caret's slide while pinned, the scrolled-to slide after.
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
		if (pin) section.dispatchEvent(new CustomEvent("talk:pin", { detail: { step } }));
		schedule();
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
		// Scrollama may have moved the image since; keep it on the marked block.
		if (section && step) showImage(section, step);
	}

	function schedule() { if (!frame) frame = requestAnimationFrame(render); }

	function caretStep() {
		const node = getSelection()?.anchorNode;
		const body = article.querySelector(".editor-body");
		if (!node || !body?.contains(node)) return undefined;
		const element = node.nodeType === 1 ? node : node.parentElement;
		return element?.closest(".scrolly-text [data-slide]") ?? null;
	}

	function onSelection() {
		const step = caretStep();
		if (step === undefined) return; // The selection is outside the article body.
		if (step && !hasSlideIndex(step)) return; // Keep the last good slide.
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
	function onGesture() { if (pin) setPin(null); }

	let refreshFrame = 0;
	const observer = new MutationObserver(() => {
		if (refreshFrame) return;
		refreshFrame = requestAnimationFrame(() => { refreshFrame = 0; refresh(); schedule(); });
	});
	observer.observe(article, { childList: true, subtree: true });
	document.addEventListener("selectionchange", onSelection);
	window.addEventListener("scroll", onScroll, { passive: true });
	window.addEventListener("wheel", onGesture, { passive: true });
	window.addEventListener("touchmove", onGesture, { passive: true });
	window.addEventListener("resize", schedule);
	refresh();
	schedule();

	return () => {
		observer.disconnect();
		for (const [section, listener] of listeners) section.removeEventListener("talk:active", listener);
		listeners.clear();
		cancelAnimationFrame(frame);
		cancelAnimationFrame(refreshFrame);
		document.removeEventListener("selectionchange", onSelection);
		window.removeEventListener("scroll", onScroll);
		window.removeEventListener("wheel", onGesture);
		window.removeEventListener("touchmove", onGesture);
		window.removeEventListener("resize", schedule);
		active?.removeAttribute(ACTIVE);
		active = null;
		for (const section of sections) for (const step of stepsOf(section)) delete step.dataset[LABEL];
		sections = [];
	};
}
