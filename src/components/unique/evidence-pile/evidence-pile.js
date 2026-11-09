// Scroll entry and expand-from-place dialog for EvidencePile.astro.
// Returns one cleanup function for every pile on the page.

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
const EASE_RETURN = "cubic-bezier(0.32, 0.72, 0, 1)";
const EXPANDED_SIZES = "(max-width: 760px) 100vw, 720px";

export function initEvidencePiles() {
	const cleanups = [...document.querySelectorAll("[data-evidence-pile]")].map(initPile);
	return () => cleanups.forEach((fn) => fn());
}

function initPile(root) {
	const events = new AbortController();
	const on = (target, type, fn, opts = {}) => target.addEventListener(type, fn, { ...opts, signal: events.signal });
	const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

	const cards = [...root.querySelectorAll("[data-ep-card]")];
	const dialog = root.querySelector(".ep-dialog");
	const panel = dialog.querySelector(".ep-panel");
	const content = dialog.querySelector(".ep-panel-content");
	const closeButton = dialog.querySelector(".ep-close");
	const toc = document.querySelector(".desktop-container");
	let tocFrame = 0;
	const syncToc = () => {
		tocFrame = 0;
		if (!toc) return;
		const pileBounds = root.getBoundingClientRect();
		const tocBounds = toc.querySelector("nav").getBoundingClientRect();
		toc.classList.toggle("ep-obscured", pileBounds.top < tocBounds.bottom && pileBounds.bottom > tocBounds.top);
	};
	const scheduleToc = () => {
		if (!tocFrame) tocFrame = requestAnimationFrame(syncToc);
	};
	on(window, "scroll", scheduleToc, { passive: true });
	on(window, "resize", scheduleToc);
	syncToc();

	// Scroll entry ----------------------------------------------------------

	let observer = null;

	const reveal = (card, delay = 0) => {
		if (!card.classList.contains("is-pending")) return;
		observer?.unobserve(card);
		card.style.setProperty("--delay", `${delay}ms`);
		card.classList.add("is-entering");
		card.classList.remove("is-pending");
		const done = () => {
			card.classList.remove("is-entering");
			card.style.removeProperty("--delay");
		};
		setTimeout(done, 800 + delay);
	};

	if (!reduceMotion.matches && "IntersectionObserver" in window) {
		const below = cards.filter((card) => card.getBoundingClientRect().top > window.innerHeight);
		if (below.length) {
			root.classList.add("is-armed");
			below.forEach((card) => card.classList.add("is-pending"));
			observer = new IntersectionObserver(
				(entries) => {
					entries
						.filter((entry) => entry.isIntersecting)
						.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
						.forEach((entry, i) => reveal(entry.target, i * 80));
				},
				// Measured against the resting layout plus the 96px entry offset.
				{ rootMargin: "0px 0px -6% 0px", threshold: 0 },
			);
			below.forEach((card) => observer.observe(card));
			// Keyboard users never land on an invisible card.
			on(root, "focusin", (e) => {
				const card = e.target.closest?.("[data-ep-card]");
				if (card) reveal(card);
			});
		}
	}

	// Expand / return ---------------------------------------------------------

	let active = null;
	let animation = null;
	let closing = false;
	let pointerStartedOutside = false;
	let previousOverflow = "";

	const lockScroll = () => {
		previousOverflow = document.documentElement.style.overflow;
		document.documentElement.style.overflow = "hidden";
	};
	const unlockScroll = () => {
		document.documentElement.style.overflow = previousOverflow;
	};

	// Transform that places the panel exactly over the card's current slot.
	const transformToCard = (card) => {
		const c = card.getBoundingClientRect();
		const p = panel.getBoundingClientRect();
		const scale = parseFloat(getComputedStyle(card).width) / parseFloat(getComputedStyle(panel).width);
		const dx = c.left + c.width / 2 - (p.left + p.width / 2);
		const dy = c.top + c.height / 2 - (p.top + p.height / 2);
		const rotate = getComputedStyle(card).rotate;
		return `translate(${dx}px, ${dy}px) rotate(${rotate === "none" ? "0deg" : rotate}) scale(${scale})`;
	};

	const matchReturningContent = (card, duration) => {
		const width = parseFloat(getComputedStyle(panel).width);
		const scale = parseFloat(getComputedStyle(card).width) / width;
		const height = panel.getBoundingClientRect().height;
		const scrollTop = panel.scrollTop;
		const source = card.querySelector(".ep-body");
		const copy = content.querySelector(".ep-body");
		const properties = ["fontSize", "lineHeight", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
			"marginTop", "marginRight", "marginBottom", "marginLeft", "rowGap", "columnGap", "borderRadius"];
		const originals = [source, ...source.querySelectorAll("*")];
		// Read every style before starting animations, avoiding interleaved layout reads/writes.
		const frames = [copy, ...copy.querySelectorAll("*")].map((element, i) => {
			const from = {};
			const to = {};
			const original = getComputedStyle(originals[i]);
			const expanded = getComputedStyle(element);
			for (const property of properties) {
				if (!/^-?[\d.]+px$/.test(original[property])) continue;
				from[property] = expanded[property];
				to[property] = `${parseFloat(original[property]) / scale}px`;
			}
			return { element, from, to };
		});
		const targetHeight = parseFloat(getComputedStyle(card).height) / scale;
		// Keep the centre fixed even when the return copy becomes taller than the viewport.
		Object.assign(panel.style, { position: "absolute", left: "50%", top: "50%", translate: "-50% -50%",
			width: `${width}px`, height: `${height}px`, maxHeight: "none", overflow: "hidden" });
		panel.scrollTop = 0;
		const timing = { duration, easing: EASE_RETURN, fill: "forwards" };
		panel.animate({ height: [`${height}px`, `${targetHeight}px`] }, timing);
		content.animate({ transform: [`translateY(${-scrollTop}px)`, "none"] }, timing);
		// Scaling alone shrinks fixed padding and metadata. Compensate those dimensions
		// so the final clone has the original card's layout before the handoff.
		frames.forEach(({ element, from, to }) => element.animate([from, to], timing));
	};

	const fadeBackdrop = (from, to, duration) => {
		try {
			dialog.animate({ opacity: [from, to] }, { duration, easing: "ease-out", fill: "forwards", pseudoElement: "::backdrop" });
		} catch {
			// Older engines cannot animate ::backdrop; it simply appears.
		}
	};

	const open = (card) => {
		if (active) return;
		active = card;

		const body = card.querySelector(".ep-body").cloneNode(true);
		body.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
		body.querySelectorAll("img, source").forEach((el) => el.setAttribute("sizes", EXPANDED_SIZES));
		body.querySelectorAll("img").forEach((img) => img.setAttribute("loading", "eager"));
		// Reserve the tweet's final geometry before responsive images select/decode.
		// Intrinsic fit-content sizing can otherwise measure only the footer first.
		const image = body.querySelector("img");
		if (image) {
			panel.style.setProperty("--ep-image-aspect", Number(image.getAttribute("width")) / Number(image.getAttribute("height")));
		}
		content.replaceChildren(body);
		panel.dataset.kind = card.dataset.kind;
		dialog.setAttribute("aria-label", card.dataset.label);

		lockScroll();
		dialog.showModal();
		panel.scrollTop = 0;
		panel.focus({ preventScroll: true });

		const from = reduceMotion.matches ? null : transformToCard(card);
		card.classList.add("is-lifted");

		if (from) {
			animation = panel.animate({ transform: [from, "none"] }, { duration: 480, easing: EASE_OUT });
			fadeBackdrop(0, 1, 320);
		}
	};

	const finishClose = () => {
		const card = active;
		animation?.cancel();
		animation = null;
		if (dialog.open) dialog.close();
		dialog.getAnimations({ subtree: true }).forEach((a) => a.cancel());
		content.replaceChildren();
		panel.removeAttribute("style");
		unlockScroll();
		active = null;
		closing = false;
		if (card) {
			card.classList.remove("is-lifted");
			card.querySelector(".ep-open").focus({ preventScroll: true });
		}
	};

	const close = () => {
		if (!active || closing) return;
		closing = true;

		if (reduceMotion.matches) {
			finishClose();
			return;
		} else {
			// Start from wherever an interrupted opening had reached.
			const current = getComputedStyle(panel).transform;
			animation?.cancel();
			const to = transformToCard(active);
			matchReturningContent(active, 400);
			animation = panel.animate(
				{ transform: [current === "none" ? "none" : current, to] },
				{ duration: 400, easing: EASE_RETURN, fill: "forwards" },
			);
			fadeBackdrop(1, 0, 320);
		}
		animation.finished.then(finishClose, () => {});
	};

	cards.forEach((card) => {
		on(card.querySelector(".ep-open"), "click", () => open(card));
	});
	on(closeButton, "click", close);
	on(dialog, "cancel", (e) => {
		e.preventDefault();
		close();
	});
	// If the browser force-closes the dialog, restore the page without animation.
	on(dialog, "close", () => {
		if (active && !closing) finishClose();
	});
	on(dialog, "pointerdown", (e) => {
		pointerStartedOutside = e.target === dialog;
	});
	on(dialog, "click", (e) => {
		if (e.target === dialog && pointerStartedOutside) close();
	});

	return () => {
		cancelAnimationFrame(tocFrame);
		toc?.classList.remove("ep-obscured");
		events.abort();
		observer?.disconnect();
		if (active) {
			closing = true;
			finishClose();
		}
		root.classList.remove("is-armed");
		cards.forEach((card) => card.classList.remove("is-pending", "is-entering"));
	};
}
