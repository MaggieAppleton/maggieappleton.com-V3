import { setupMobileTalkVideos } from './mobile-talk-videos.js';

// The normal talk layout owns scrolling; the frame owns slide rendering only.
export function setupRevealTalk(section) {
  if (section.dataset.revealInitialized) return;
  section.dataset.revealInitialized = 'true';
  const frame = section.querySelector('.reveal-frame');
  const steps = [...section.querySelectorAll('[data-slide]')];
  const desktop = matchMedia('(min-width: 1201px)');
  const cleanupMobileVideos = setupMobileTalkVideos(section);
  let states = [];
  let active = -1;
  let pending = 0;
  // The local editor pins the slide whose transcript holds the caret, so the
  // frame shows what is being written even when that block is off-centre.
  let pinned = -1;
  let ready = false;
  const send = () => {
    if (!ready || active < 0) return;
    const index = Number(steps[active].dataset.slide);
    const isVideo = Boolean(states[index]?.video);
    frame.style.pointerEvents = isVideo ? 'auto' : '';
    frame.tabIndex = isVideo ? 0 : -1;
    frame.contentWindow?.postMessage({ type: 'talk:go', index }, location.origin);
  };
  const update = () => {
    pending = 0;
    if (!desktop.matches) {
      if (active >= 0) {
        active = -1;
        frame.style.pointerEvents = '';
        frame.tabIndex = -1;
        frame.contentWindow?.postMessage({ type: 'talk:suspend' }, location.origin);
      }
      return;
    }
    if (!steps.length) return;
    let next = 0;
    if (pinned >= 0) next = pinned;
    else steps.forEach((step, index) => {
      if (step.getBoundingClientRect().top <= innerHeight * 0.5) next = index;
    });
    if (next === active) return;
    active = next;
    section.toggleAttribute('data-first-slide', next === 0);
    section.dispatchEvent(new CustomEvent('talk:active', { detail: { step: steps[active] } }));
    send();
  };
  const schedule = () => { if (!pending) pending = requestAnimationFrame(update); };
  const message = event => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow || event.data?.type !== 'talk:ready') return;
    states = event.data.states || [];
    ready = true;
    update();
    send();
  };
  const pin = event => {
    pinned = steps.indexOf(event.detail?.step);
    schedule();
  };
  section.addEventListener('talk:pin', pin);
  window.addEventListener('message', message);
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  frame.contentWindow?.postMessage({ type: 'talk:connect' }, location.origin);
  update();
  document.addEventListener('astro:before-swap', () => {
    section.removeEventListener('talk:pin', pin);
    window.removeEventListener('message', message);
    window.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
    cancelAnimationFrame(pending);
    cleanupMobileVideos();
    delete section.dataset.revealInitialized;
  }, { once: true });
}
