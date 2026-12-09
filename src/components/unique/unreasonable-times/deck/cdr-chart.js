// Carbon removal range chart (slide ve-cdr-chart): nine IPCC removal methods as ranges, seen through three lenses
// (Scale, Cost, Readiness), each with a draggable threshold line; methods that don't meet it fade. Warming-target
// presets glide the Scale line. Mounted by js/slide-widgets.js into <div data-widget="cdr-chart">; styled by the
// .ve-chart rules in css/slides.css. Text sizes are slide px: the SVG's viewBox matches its rendered size.
(function () {
  // IPCC AR6 WGIII Ch.12 (Table 12.6): potential GtCO2/yr, cost USD/tCO2, technology readiness level.
  const GROUPS = [
    { name: 'Ready now', proven: true, rows: [
      { m: 'Reforestation', p: [0.5, 10], c: [0, 240], t: [8, 9] },
      { m: 'Agroforestry', p: [0.3, 9.4], c: [20, 150], t: [8, 9] }, // cost is a PLACEHOLDER: the IPCC gives no estimate
      { m: 'Soil carbon', p: [0.6, 9.3], c: [-45, 100], t: [8, 9] },
    ] },
    { name: 'Being tested', rows: [
      { m: 'Direct air capture', p: [5, 40], c: [100, 300], t: [6, 6] },
      { m: 'Bioenergy + capture', p: [0.5, 11], c: [15, 400], t: [5, 6] },
      { m: 'Biochar', p: [0.3, 6.6], c: [10, 345], t: [6, 7] },
    ] },
    { name: 'Lab stage', rows: [
      { m: 'Ocean alkalinity', p: [1, 100], c: [40, 260], t: [1, 2] },
      { m: 'Rock weathering', p: [2, 4], c: [50, 200], t: [3, 4] },
      { m: 'Ocean fertilisation', p: [1, 3], c: [50, 500], t: [1, 2] },
    ] },
  ];
  const PRESETS = [
    { label: 'today', text: 'Removed today', v: 2.2 },
    { label: 'below 2°C', text: 'Below 2°C', v: 7.5 },
    { label: 'near 1.5°C', text: '1.5°C', v: 8.75 },
  ];
  const W = 1104, X0 = 232, X1 = 1076, TOP = 52, ROW = 38, GAP = 20;
  const NS = 'http://www.w3.org/2000/svg';
  const fmt = (v) => (v < 1 ? v.toFixed(1) : v < 10 ? v.toFixed(1).replace(/\.0$/, '') : String(Math.round(v)));
  const word = (v) => { const t = Math.round(v); return t >= 7 ? 'High' : t >= 4 ? 'Medium' : 'Low'; };

  function lenses() {
    const L = {
      scale: { tab: 'Scale', min: 0.1, max: 100, log: true, value: 1,
        ticks: [0.1, 1, 10, 100], tick: String, axis: 'Billion tonnes of CO₂ removed per year',
        line: (v) => `We need ${fmt(v)} Gt a year`,
        bar: (r) => r.p, pass: (r, v) => r.p[1] >= v },
      cost: { tab: 'Cost', min: -50, max: 600, value: 200,
        ticks: [0, 200, 400, 600], tick: (v) => `$${v}`, axis: 'US dollars per tonne of CO₂ removed',
        line: (v) => (v >= 595 ? 'Any price' : `We’d pay up to $${Math.round(v)} a tonne`),
        // passes only if the whole cost range is within budget
        bar: (r) => r.c, pass: (r, v) => v >= 595 || r.c[1] <= v },
      ready: { tab: 'Readiness', min: 0.5, max: 9.5, value: 5, rev: true,
        // technology readiness levels 1–9 underneath, shown as words; high on the left
        ticks: [9, 5, 1], tick: (v) => ({ 9: 'High', 5: 'Medium', 1: 'Low' })[v],
        axis: 'How ready the technology is (high: proven at scale, low: lab idea)',
        line: (v) => (v < 1 ? 'Any readiness' : `At least ${word(v).toLowerCase()} readiness`),
        // each level is a step: a block, so a single level (direct air capture = 6) still shows
        bar: (r) => [r.t[0] - 0.42, r.t[1] + 0.42], pass: (r, v) => v < 1 || r.t[1] >= Math.round(v) },
    };
    for (const l of Object.values(L)) {
      const lo = l.log ? Math.log10(l.min) : l.min;
      const hi = l.log ? Math.log10(l.max) : l.max;
      const f = (v) => ((l.log ? Math.log10(v) : v) - lo) / (hi - lo);
      l.x = (v) => (l.rev ? X1 - f(v) * (X1 - X0) : X0 + f(v) * (X1 - X0));
      l.v = (x) => {
        let t = Math.min(1, Math.max(0, (x - X0) / (X1 - X0)));
        if (l.rev) t = 1 - t;
        const u = lo + t * (hi - lo);
        return l.log ? 10 ** u : u;
      };
    }
    return L;
  }

  function mount(root) {
    const L = lenses();
    let lens = 'scale';
    let preset = null;
    let anim = 0;

    const controls = document.createElement('div');
    controls.className = 've-controls';
    const tabs = document.createElement('div');
    tabs.className = 've-tabs';
    const presets = document.createElement('div');
    presets.className = 've-presets';
    controls.append(tabs, presets);

    const svg = document.createElementNS(NS, 'svg');
    const el = (tag, attrs, text, parent = svg) => {
      const n = document.createElementNS(NS, tag);
      for (const k in attrs) n.setAttribute(k, attrs[k]);
      if (text != null) n.textContent = text;
      parent.appendChild(n);
      return n;
    };

    // rows, grouped by readiness
    let y = TOP;
    const rows = [];
    GROUPS.forEach((g, gi) => {
      if (gi) y += GAP; // groups (ready now, being tested, lab stage) read from the gap alone
      g.rows.forEach((r) => { rows.push({ ...r, proven: !!g.proven, y: y + ROW / 2, bars: {} }); y += ROW; });
    });
    const BOTTOM = y + 4;
    const H = BOTTOM + 50;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Interactive range chart of nine carbon dioxide removal methods from the IPCC, grouped by maturity, with a draggable line for how much removal is needed per year. Methods whose estimated range reaches the line are highlighted.');
    el('rect', { x: X0 - 24, y: 0, width: X1 - X0 + 48, height: H, fill: 'transparent' }); // drag surface

    // one layer per lens
    const layers = {};
    for (const [key, l] of Object.entries(L)) {
      const g = layers[key] = el('g', {});
      if (key === 'ready') for (let t = 1; t <= 9; t++) el('line', { class: 'grid', x1: l.x(t), x2: l.x(t), y1: TOP, y2: BOTTOM }, null, g);
      for (const v of l.ticks) {
        el('line', { class: v === 0 ? 'grid zero' : 'grid', x1: l.x(v), x2: l.x(v), y1: TOP, y2: BOTTOM }, null, g);
        el('text', { class: 'tick', x: l.x(v), y: BOTTOM + 22, 'text-anchor': 'middle' }, l.tick(v), g);
      }
      el('text', { class: 'tick', x: (X0 + X1) / 2, y: BOTTOM + 44, 'text-anchor': 'middle' }, l.axis, g);
      if (key === 'scale') {
        el('rect', { class: 'band', x: l.x(6), y: TOP, width: l.x(10) - l.x(6), height: BOTTOM - TOP }, null, g);
        el('text', { class: 'band-label', x: (l.x(6) + l.x(10)) / 2, y: BOTTOM - 8, 'text-anchor': 'middle' }, '1.5–2°C needs', g);
        el('line', { class: 'yardstick', x1: l.x(38.1), x2: l.x(38.1), y1: TOP, y2: BOTTOM }, null, g);
        el('text', { class: 'tick', x: l.x(38.1), y: TOP - 8, 'text-anchor': 'middle' }, 'what we emit', g);
      }
      for (const r of rows) {
        const b = l.bar(r);
        r.bars[key] = el('line', { class: 'bar', x1: l.x(b[0]), x2: l.x(b[1]), y1: r.y, y2: r.y }, null, g);
      }
      const lineG = el('g', { class: 'threshold' }, null, g);
      l.lineEl = el('line', { y1: TOP - 18, y2: BOTTOM }, null, lineG);
      l.knob = el('circle', { r: 9, cy: TOP - 18 }, null, lineG);
      l.lbl = el('text', { y: TOP - 34, 'text-anchor': 'middle' }, '', lineG);
    }
    for (const r of rows) r.name = el('text', { class: 'name', x: X0 - 20, y: r.y + 7, 'text-anchor': 'end' }, r.m);

    for (const [key, l] of Object.entries(L)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = l.tab;
      b.tabIndex = -1;
      b.addEventListener('click', () => { if (!SlideWidgets.live(root)) return; cancelAnimationFrame(anim); lens = key; render(); });
      tabs.append(b);
      l.tabBtn = b;
    }
    const presetBtns = PRESETS.map((pr) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = pr.text;
      b.dataset.label = pr.label;
      b.tabIndex = -1;
      b.addEventListener('click', () => { if (SlideWidgets.live(root)) glide(pr.v, pr.label); });
      presets.append(b);
      return b;
    });

    function render() {
      for (const [k, g] of Object.entries(layers)) g.style.display = k === lens ? '' : 'none';
      presets.style.visibility = lens === 'scale' ? 'visible' : 'hidden';
      for (const [k, l] of Object.entries(L)) {
        const x = l.x(l.value);
        l.lineEl.setAttribute('x1', x);
        l.lineEl.setAttribute('x2', x);
        l.knob.setAttribute('cx', x);
        l.lbl.setAttribute('x', Math.min(X1 - 115, Math.max(X0 + 115, x)));
        l.lbl.textContent = l.line(l.value);
        l.tabBtn.classList.toggle('on', k === lens);
      }
      // each lens filters only on its own line
      for (const r of rows) {
        const ok = L[lens].pass(r, L[lens].value);
        for (const b of Object.values(r.bars)) b.classList.toggle('out', !ok);
        r.name.classList.toggle('out', !ok);
      }
      for (const b of presetBtns) b.classList.toggle('on', b.dataset.label === preset);
    }
    function set(v, label) {
      const l = L[lens];
      l.value = Math.min(l.max, Math.max(l.min, v));
      preset = label || null;
      render();
    }
    function glide(to, label) {
      cancelAnimationFrame(anim);
      lens = 'scale';
      const from = Math.log10(L.scale.value);
      const end = Math.log10(to);
      const t0 = performance.now();
      const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const D = reduce ? 0 : 650;
      const step = (now) => {
        const t = D ? Math.min(1, (now - t0) / D) : 1;
        const k = 1 - (1 - t) ** 3;
        set(10 ** (from + (end - from) * k), label);
        if (t < 1) anim = requestAnimationFrame(step);
      };
      anim = requestAnimationFrame(step);
    }

    // dragging: anywhere on the chart moves the current lens's line
    let dragging = false;
    const toV = (e) => {
      const pt = svg.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      return L[lens].v(pt.matrixTransform(svg.getScreenCTM().inverse()).x);
    };
    svg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !SlideWidgets.live(root)) return;
      dragging = true;
      cancelAnimationFrame(anim);
      svg.setPointerCapture(e.pointerId);
      set(toV(e));
    });
    svg.addEventListener('pointermove', (e) => { if (dragging) set(toV(e)); });
    const stop = () => { dragging = false; };
    svg.addEventListener('pointerup', stop);
    svg.addEventListener('pointercancel', stop);

    // Presses here belong to the chart, not to the deck: no advancing on click, no swipes, no slide drags or
    // element picks up close in the editor. Buttons take no focus, so Space and the arrows keep driving Reveal.
    for (const type of ['pointerdown', 'mousedown', 'touchstart', 'click']) {
      root.addEventListener(type, (e) => {
        if (!SlideWidgets.live(root)) return;
        e.stopPropagation();
        if (type === 'mousedown' && e.target.closest('button')) e.preventDefault();
      });
    }

    root.replaceChildren(controls, svg);
    render();
  }

  SlideWidgets.register('cdr-chart', mount);
})();
