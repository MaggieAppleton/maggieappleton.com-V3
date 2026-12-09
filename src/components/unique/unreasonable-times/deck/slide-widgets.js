// Slide widgets: interactive pieces inside inline .ft-slide scenes.
// A scene can't carry its own script (isInlineScene() rejects <script> and on* handlers), so it names a widget on an
// empty element instead: <div data-widget="cdr-chart"></div>. Widget files (js/widgets/*.js) register a mount
// function here, and every element naming it is mounted once as it appears: in the editor (cards re-render often),
// present.html (and the speaker view's previews) and the built index.html. A classic script, so index.html can load it
// from file://.
//
// A widget calls SlideWidgets.live(el) before handling a press: true in a presentation and on the slide open up close
// in the editor, false on the editor's overview cards and in Reveal's overview, where a press must still select,
// drag or jump to the slide.
(function () {
  const registry = Object.create(null);
  let queued = false;

  function mountAll() {
    queued = false;
    for (const el of document.querySelectorAll('[data-widget]:not([data-widget-mounted])')) {
      const mount = registry[el.dataset.widget];
      if (!mount) continue;
      el.setAttribute('data-widget-mounted', '');
      try { mount(el); } catch (err) { console.error(`Slide widget "${el.dataset.widget}" failed to mount`, err); }
    }
  }

  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(mountAll);
  }

  function live(el) {
    if (el.closest('.reveal.overview')) return false;
    const card = el.closest('.card');
    return !card || card.classList.contains('focused');
  }

  window.SlideWidgets = {
    register(name, mount) { registry[name] = mount; schedule(); },
    live,
  };

  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  schedule();
})();
