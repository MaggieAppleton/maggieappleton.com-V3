// Step media: a video that plays once when its carousel steps to it, not when its slide appears.
// Mark it <video data-step-play muted playsinline preload="auto"> (no autoplay, data-autoplay or loop, so Reveal's own
// slide-level autoplay leaves it alone). It plays from the start each time its .carousel-item becomes the current one
// (the count of visible .carousel-steps fragments equals the item's --n) on the present slide, and pauses and rewinds
// to its first frame when the carousel steps away. A video outside a carousel plays whenever its slide is present.
// Nothing plays in the speaker view's "next" frame (&still), in Reveal's overview or outside Reveal (the editor shows
// the first frame). A classic script, so index.html can load it from file://.
(function () {
  if (new URLSearchParams(location.search).has('still')) return;
  const current = new WeakMap(); // video -> was current at the last check
  const rewinds = new WeakMap(); // video -> pending rewind timer
  let queued = false;

  function isCurrent(v) {
    const section = v.closest('.reveal .slides section');
    if (!section || !section.classList.contains('present') || v.closest('.reveal.overview')) return false;
    const item = v.closest('.carousel-item');
    const carousel = item && item.closest('.carousel');
    if (!carousel) return true;
    const n = parseInt(getComputedStyle(item).getPropertyValue('--n'), 10);
    const index = Number.isNaN(n) ? [...item.parentElement.children].indexOf(item) : n;
    return carousel.querySelectorAll('.carousel-steps > .fragment.visible').length === index;
  }

  function check() {
    queued = false;
    for (const v of document.querySelectorAll('video[data-step-play]')) {
      const now = isCurrent(v);
      if (now === (current.get(v) || false)) continue;
      current.set(v, now);
      clearTimeout(rewinds.get(v));
      if (now) {
        v.muted = true;
        v.currentTime = 0;
        const p = v.play();
        if (p && p.catch) p.catch(() => {});
      } else {
        v.pause();
        // Rewind once the carousel has slid it aside, so stepping back finds it on its first frame again.
        rewinds.set(v, setTimeout(() => { if (!current.get(v)) v.currentTime = 0; }, 900));
      }
    }
  }

  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(check);
  }

  new MutationObserver(schedule).observe(document.documentElement, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['class'],
  });
  schedule();
})();
