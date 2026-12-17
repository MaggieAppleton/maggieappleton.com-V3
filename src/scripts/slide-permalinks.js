// Links to individual talk slides: #slide-9 points at the 9th transcript step.
// Gives each step an id, keeps the sticky folio's number in step with the
// active slide, copies a slide's link when its folio is clicked, and scrolls
// to the linked slide when the page opens on a #slide-N hash.

const COPIED_MS = 1600;
const desktop = () => matchMedia("(min-width: 1201px)").matches;

function slideUrl(number) {
	return `${location.origin}${location.pathname}#slide-${number}`;
}

async function copy(text) {
	try {
		await navigator.clipboard.writeText(text);
	} catch {
		const field = document.createElement("textarea");
		field.value = text;
		field.style.position = "fixed";
		field.style.opacity = "0";
		document.body.append(field);
		field.select();
		document.execCommand("copy");
		field.remove();
	}
}

// One delegated listener survives view transitions.
document.addEventListener("click", async (event) => {
	const folio = event.target.closest?.(".slide-folio");
	if (!folio) return;
	await copy(slideUrl(folio.dataset.slideNumber));
	folio.setAttribute("data-copied", "");
	clearTimeout(folio._copiedTimer);
	folio._copiedTimer = setTimeout(() => folio.removeAttribute("data-copied"), COPIED_MS);
});

function scrollToSlide(section, number) {
	const step = section.querySelector(`#slide-${number}`);
	if (!step) return;
	// Mobile images sit beside their step only through CSS order, so jump to the image.
	const target = desktop()
		? step
		: section.querySelector(`.mobile-image[data-for-slide="${number - 1}"]`) || step;
	const rect = target.getBoundingClientRect();
	const top = desktop()
		? scrollY + rect.top + rect.height / 2 - innerHeight / 2
		: scrollY + rect.top - 24;
	window.scrollTo({ top, behavior: "instant" });
}

export function setupSlidePermalinks(section) {
	if (section.dataset.permalinksInitialized) return;
	section.dataset.permalinksInitialized = "true";

	const steps = [...section.querySelectorAll("[data-slide]")];
	steps.forEach((step) => {
		if (!step.id) step.id = `slide-${Number(step.dataset.slide) + 1}`;
	});

	const folio = section.querySelector(".stack-folio");
	let pending = 0;
	let active = -1;
	const update = () => {
		pending = 0;
		if (!folio || !steps.length) return;
		// Same rule as the slide frame: a step is active once its top passes mid-screen.
		let next = 0;
		steps.forEach((step, index) => {
			if (step.getBoundingClientRect().top <= innerHeight * 0.5) next = index;
		});
		if (next === active) return;
		active = next;
		const number = Number(steps[next].dataset.slide) + 1;
		folio.dataset.slideNumber = String(number);
		folio.setAttribute("aria-label", `Copy link to slide ${number}`);
		folio.querySelector(".current").textContent = String(number);
	};
	const schedule = () => {
		if (!pending) pending = requestAnimationFrame(update);
	};
	window.addEventListener("scroll", schedule, { passive: true });
	window.addEventListener("resize", schedule);
	update();

	// Layout can still shift as fonts and the page finish loading, so jump again
	// then, unless the reader has started scrolling on their own.
	const match = location.hash.match(/^#slide-(\d+)$/);
	if (match) {
		const number = Number(match[1]);
		let userScrolled = false;
		const stop = () => (userScrolled = true);
		const jump = () => !userScrolled && scrollToSlide(section, number);
		["wheel", "touchstart", "keydown"].forEach((type) =>
			addEventListener(type, stop, { once: true, passive: true }),
		);
		requestAnimationFrame(jump);
		document.fonts?.ready.then(jump);
		if (document.readyState !== "complete") addEventListener("load", jump, { once: true });
	}

	document.addEventListener(
		"astro:before-swap",
		() => {
			window.removeEventListener("scroll", schedule);
			window.removeEventListener("resize", schedule);
			cancelAnimationFrame(pending);
			delete section.dataset.permalinksInitialized;
		},
		{ once: true },
	);
}
