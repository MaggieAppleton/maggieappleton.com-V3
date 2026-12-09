// Starts the embedded deck and lets the talk page drive it by scroll. A classic script: it runs after the deck's own
// classic scripts (Reveal, DeckThemeRuntime, MagicMoveRotation), which it reads as globals.
(function () {
  const sections = [...document.querySelectorAll('.slides > section')];
  DeckThemeRuntime.applyDeckTheme(document.documentElement, window.DECK_THEME_SETTINGS);

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const deck = new Reveal({
    width: 1280, height: 720, margin: 0, center: true,
    hash: false, embedded: true, keyboard: false, touch: false, overview: false, help: false, pause: false, mouseWheel: false,
    controls: false, progress: false, slideNumber: false,
    transition: reducedMotion.matches ? 'none' : 'fade', transitionSpeed: 'fast',
    autoAnimate: !reducedMotion.matches,
    autoAnimateEasing: 'cubic-bezier(0.22, 1, 0.36, 1)', autoAnimateDuration: 0.6, autoAnimateUnmatched: true,
    autoAnimateMatcher(fromSlide, toSlide) {
      return MagicMoveRotation.adjust(this.getAutoAnimatePairs(fromSlide, toSlide)
        .filter(({ from, to }) => !from.closest('.is-hidden, .is-cleared') && !to.closest('.is-hidden, .is-cleared')), this);
    },
  });
  MagicMoveRotation.install(deck);
  window.deck = deck;

  reducedMotion.addEventListener('change', ({ matches }) => {
    deck.configure({ autoAnimate: !matches, transition: matches ? 'none' : 'fade' });
  });

  const pauseVideos = () => document.querySelectorAll('.reveal video').forEach(video => video.pause());
  // Videos are preload="none" so the page doesn't fetch every clip up front. Reveal only autoplays a video once it has
  // data, so start the current slide's clips here; the load this kicks off lets Reveal take over from there.
  const playCurrent = () => deck.getCurrentSlide()?.querySelectorAll('video[data-autoplay]').forEach(video => {
    if (video.paused) video.play().catch(() => {});
  });
  deck.on('slidechanged', playCurrent);

  deck.initialize().then(() => {
    // Keep theme marks clear of text, again once the fonts have loaded.
    const clear = () => sections.forEach(section => DeckThemeRuntime.clearMarks(section));
    clear();
    document.fonts?.ready.then(clear);
    document.fonts?.load('650 60px "Allo"').then(clear, () => {});

    // One state per slide and per fragment step, in the order the transcript's data-slide blocks follow.
    const states = deck.getSlides().flatMap((slide, h) => {
      const base = { h, v: 0, f: -1, source: slide.dataset.slideId, video: false };
      const fragments = [...new Set([...slide.querySelectorAll('.fragment')]
        .map(fragment => Number(fragment.dataset.fragmentIndex)))].sort((a, b) => a - b);
      return [base, ...fragments.map(f => ({ ...base, f }))];
    });
    const send = () => parent.postMessage({ type: 'talk:ready', states }, location.origin);
    addEventListener('message', event => {
      if (event.source !== parent || event.origin !== location.origin) return;
      if (event.data?.type === 'talk:connect') send();
      if (event.data?.type === 'talk:suspend') pauseVideos();
      if (event.data?.type !== 'talk:go' || !Number.isInteger(event.data.index)) return;
      const state = states[event.data.index];
      if (state) {
        deck.slide(state.h, state.v, state.f);
        playCurrent();
      }
    });
    send();
  });
})();
