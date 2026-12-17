import assert from "node:assert/strict";
import test from "node:test";
import { hasSlideIndex, mountTalkSlides, slideLabel } from "../../src/editor/client/talk-slides.mjs";
import { mountForPage } from "../../src/editor/client/mount-lifecycle.mjs";

// A just-big-enough DOM for the talk slide labels: sections, slide blocks with
// fixed positions, slide images, and counted window/section listeners.
function fakeTalk({ reveal = false, slides = ["0", "1", "2"], tops = [100, 400, 700] } = {}) {
	const counts = new Map();
	const track = (target, name) => {
		const add = target.addEventListener.bind(target);
		const remove = target.removeEventListener.bind(target);
		target.addEventListener = (type, listener, options) => {
			counts.set(`${name}:${type}`, (counts.get(`${name}:${type}`) ?? 0) + 1);
			add(type, listener, options);
		};
		target.removeEventListener = (type, listener, options) => {
			counts.set(`${name}:${type}`, (counts.get(`${name}:${type}`) ?? 0) - 1);
			remove(type, listener, options);
		};
	};
	const body = { contains: (node) => steps.some((step) => step === node || step.paragraph === node) };
	const section = new EventTarget();
	track(section, "section");
	section.isConnected = true;
	section.attributes = new Set(reveal ? ["data-reveal-src"] : []);
	section.hasAttribute = (name) => section.attributes.has(name);
	section.getBoundingClientRect = () => ({ top: 0, bottom: 2000 });
	const images = slides.map((slide) => ({
		dataset: { imgIndex: slide },
		classList: { active: false, toggle(name, on) { this.active = on; } },
	}));
	const panel = { offsetParent: reveal ? {} : null };
	const steps = slides.map((slide, index) => {
		const step = {
			dataset: { slide, fragment: "-1" },
			isConnected: true,
			attributes: new Set(),
			top: tops[index],
			getBoundingClientRect() { return { top: this.top, bottom: this.top + 300 }; },
			setAttribute(name) { this.attributes.add(name); },
			removeAttribute(name) { this.attributes.delete(name); },
			closest: (selector) => (selector === ".scrolly-section" ? section : step),
		};
		step.paragraph = { nodeType: 1, closest: () => step };
		return step;
	});
	section.querySelectorAll = (selector) => (selector === ".scrolly-img" ? images
		: selector === ".scrolly-text [data-slide]" ? steps : []);
	section.querySelector = (selector) => (selector === ".scrolly-images" ? panel : null);
	const article = {
		querySelectorAll: (selector) => (selector === ".editor-body .scrolly-section" ? [section] : []),
		querySelector: (selector) => (selector === ".editor-body" ? body : null),
	};
	return { article, section, steps, images, counts, track };
}

function installGlobals() {
	const frames = [];
	const window = new EventTarget();
	const document = new EventTarget();
	let anchorNode = null;
	const globals = {
		window, document, innerHeight: 1000, scrollY: 0,
		requestAnimationFrame: (callback) => frames.push(callback),
		cancelAnimationFrame: () => {},
		getSelection: () => ({ anchorNode }),
		MutationObserver: class { observe() {} disconnect() {} },
	};
	const previous = {};
	for (const [key, value] of Object.entries(globals)) {
		previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
		Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
	}
	return {
		window, document, frames,
		flush() { while (frames.length) frames.shift()(); },
		select(node) { anchorNode = node; document.dispatchEvent(new Event("selectionchange")); },
		restore() {
			for (const [key, descriptor] of Object.entries(previous)) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else delete globalThis[key];
			}
		},
	};
}

const activeImage = (images) => images.find((image) => image.classList.active)?.dataset.imgIndex;
const marked = (steps) => steps.filter((step) => step.attributes.has("data-editor-slide-active")).map((step) => step.dataset.slide);

test("labels count from one, name build steps, and refuse malformed indices", () => {
	assert.equal(slideLabel({ dataset: { slide: "13", fragment: "-1" } }), "Slide 14");
	assert.equal(slideLabel({ dataset: { slide: "3", fragment: "0" } }), "Slide 4 · step 1");
	for (const slide of ["", "x", "1.5", "-1", " 2", undefined]) {
		assert.equal(hasSlideIndex({ dataset: { slide } }), false, `"${slide}" is not an index`);
		assert.equal(slideLabel({ dataset: { slide, fragment: "-1" } }), null);
	}
});

test("malformed slide blocks get no label and are never marked", (t) => {
	const env = installGlobals();
	t.after(env.restore);
	const talk = fakeTalk({ slides: ["0", "", "nope"], tops: [100, 200, 300] });
	const cleanup = mountTalkSlides(talk.article);
	env.flush();
	assert.deepEqual(talk.steps.map((step) => step.dataset.editorSlideLabel), ["Slide 1", undefined, undefined]);
	assert.deepEqual(marked(talk.steps), ["0"]);
	env.select(talk.steps[2].paragraph);
	env.flush();
	assert.deepEqual(marked(talk.steps), ["0"], "a caret in a malformed block keeps the last good slide");
	cleanup();
});

test("an image-only talk's image follows the caret, then the page after a scroll hands back", (t) => {
	const env = installGlobals();
	t.after(env.restore);
	// Block 2 starts below the centre line, so scrolling alone marks block 1.
	const talk = fakeTalk({ tops: [-400, 300, 700] });
	const cleanup = mountTalkSlides(talk.article);
	env.flush();
	assert.deepEqual(marked(talk.steps), ["1"]);
	assert.equal(activeImage(talk.images), "1");

	env.select(talk.steps[2].paragraph);
	env.flush();
	assert.deepEqual(marked(talk.steps), ["2"]);
	assert.equal(activeImage(talk.images), "2");

	// A small wheel scroll inside the same step releases the pin: block and image agree again.
	env.window.dispatchEvent(new Event("wheel"));
	env.flush();
	assert.deepEqual(marked(talk.steps), ["1"]);
	assert.equal(activeImage(talk.images), "1");

	// If Scrollama moves the image on its own, the next frame puts it back on the marked block.
	talk.images.forEach((image) => image.classList.toggle("active", image.dataset.imgIndex === "2"));
	env.window.dispatchEvent(new Event("scroll"));
	env.flush();
	assert.equal(activeImage(talk.images), "1");
	cleanup();
});

test("a Reveal talk is pinned to the caret's slide and released by a scroll gesture", (t) => {
	const env = installGlobals();
	t.after(env.restore);
	const talk = fakeTalk({ reveal: true, tops: [-400, 300, 700] });
	const pins = [];
	talk.section.addEventListener("talk:pin", (event) => pins.push(event.detail.step?.dataset.slide ?? null));
	const cleanup = mountTalkSlides(talk.article);
	env.select(talk.steps[2].paragraph);
	env.window.dispatchEvent(new Event("wheel"));
	assert.deepEqual(pins, ["2", null]);
	// The frame reports what it shows; that is what gets marked, and images are left to Reveal.
	talk.section.dispatchEvent(new CustomEvent("talk:active", { detail: { step: talk.steps[1] } }));
	env.flush();
	assert.deepEqual(marked(talk.steps), ["1"]);
	assert.equal(activeImage(talk.images), undefined);
	cleanup();
});

test("cleanup removes every listener it added, including each section's talk:active", (t) => {
	const env = installGlobals();
	t.after(env.restore);
	const talk = fakeTalk();
	talk.track(env.window, "window");
	talk.track(env.document, "document");
	const cleanup = mountTalkSlides(talk.article);
	env.flush();
	assert.equal(talk.counts.get("section:talk:active"), 1);
	assert.ok([...talk.counts.values()].some((count) => count > 0));
	cleanup();
	for (const [key, count] of talk.counts) assert.equal(count, 0, `${key} is still listening`);
	assert.deepEqual(marked(talk.steps), [], "the marked block is cleared");
	// After cleanup, nothing reacts any more.
	talk.section.dispatchEvent(new CustomEvent("talk:active", { detail: { step: talk.steps[0] } }));
	env.select(talk.steps[2].paragraph);
	assert.equal(env.frames.length, 0);
});

test("the page lifecycle tears the talk chrome down on unload and never stacks a remount", (t) => {
	const env = installGlobals();
	t.after(env.restore);
	let observing = 0;
	globalThis.MutationObserver = class {
		observe() { observing += 1; this.live = true; }
		disconnect() { if (this.live) observing -= 1; this.live = false; }
	};
	const talk = fakeTalk();
	talk.track(env.window, "window");
	talk.track(env.document, "document");
	const options = { window: env.window, document: env.document };
	const mount = () => mountTalkSlides(talk.article);

	mountForPage(mount, options);
	env.flush();
	const once = Object.fromEntries(talk.counts);
	assert.equal(observing, 1);
	assert.equal(once["window:pagehide"], 1, "the lifecycle listens for unload");
	assert.equal(talk.steps[0].dataset.editorSlideLabel, "Slide 1");

	// Mounting again tears the first instance down before the second starts.
	mountForPage(mount, options);
	env.flush();
	assert.deepEqual(Object.fromEntries(talk.counts), once, "a remount leaves exactly one set of listeners");
	assert.equal(observing, 1, "a remount leaves exactly one observer");
	assert.deepEqual(marked(talk.steps), ["1"]);

	// A back/forward cache pagehide keeps the page alive, so nothing is torn down.
	env.window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true }));
	assert.deepEqual(Object.fromEntries(talk.counts), once);

	env.window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: false }));
	for (const [key, count] of talk.counts) assert.equal(count, 0, `${key} is still listening`);
	assert.equal(observing, 0, "the observer is disconnected");
	assert.deepEqual(marked(talk.steps), [], "the marked block is cleared");
	assert.deepEqual(talk.steps.map((step) => step.dataset.editorSlideLabel), [undefined, undefined, undefined], "slide labels are removed");
});

test("an Astro page swap also tears the mount down, once", (t) => {
	const env = installGlobals();
	t.after(env.restore);
	let cleanups = 0;
	const options = { window: env.window, document: env.document };
	const teardown = mountForPage(() => () => { cleanups += 1; }, options);
	env.document.dispatchEvent(new Event("astro:before-swap"));
	env.window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: false }));
	teardown();
	assert.equal(cleanups, 1);
	// A mount that failed and returned nothing is still safe to tear down.
	mountForPage(() => undefined, options)();
});
