// Rotation in Magic Move. Reveal's auto-animate measures bounding boxes and morphs a matched pair with a
// top-left translate and scale, so a pair whose rotation differs snaps to its new angle (and a turned element that
// moves drifts, since Reveal's translate runs inside the turn). For those pairs this takes over: Reveal keeps
// fading colour and opacity, and we animate the element's own translate, rotate and scale properties with the Web
// Animations API, from where the old element was (centre, size, angle) to where the new one is.
//
// A classic script (no import/export): index.html loads it from file://, present.js imports it for its side
// effect, and tests read the pure functions from globalThis.MagicMoveRotation.
(function (root) {
  'use strict';

  const EPS_ANGLE = 0.05; // degrees
  const EPS_PX = 0.5; // slide px
  // Reveal's default styles minus the ones that change an element's size (our scale covers size).
  const STYLES = ['opacity', 'color', 'background-color', 'border-color', 'border-radius', 'outline', 'outline-offset'];

  const num = (s) => { const v = parseFloat(s); return Number.isFinite(v) ? v : 0; };

  /** A computed `rotate` value ("none", "45deg", "0 0 1 45deg", "0.5turn") in degrees. */
  function parseRotate(value) {
    const v = String(value || '').trim();
    if (!v || v === 'none') return 0;
    const angle = v.split(/\s+/).pop();
    const n = parseFloat(angle);
    if (!Number.isFinite(n)) return 0;
    if (angle.endsWith('rad')) return (n * 180) / Math.PI;
    if (angle.endsWith('grad')) return n * 0.9;
    if (angle.endsWith('turn')) return n * 360;
    return n;
  }

  /** A computed `scale` value ("none", "1.2", "1.2 0.8") as [sx, sy]. */
  function parseScale(value) {
    const v = String(value || '').trim();
    if (!v || v === 'none') return [1, 1];
    const parts = v.split(/\s+/).map((p) => (p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p)));
    const sx = Number.isFinite(parts[0]) ? parts[0] : 1;
    const sy = Number.isFinite(parts[1]) ? parts[1] : sx;
    return [sx, sy];
  }

  /** A computed `translate` value ("none", "10px", "10px -4px", "50% 0px") as [x, y] px for a box of w×h. */
  function parseTranslate(value, w = 0, h = 0) {
    const v = String(value || '').trim();
    if (!v || v === 'none') return [0, 0];
    const parts = v.split(/\s+/);
    const len = (p, size) => (p && p.endsWith('%') ? (parseFloat(p) / 100) * size : num(p));
    return [len(parts[0], w), len(parts[1], h)];
  }

  /** A computed `transform` ("none", "matrix(a, b, c, d, e, f)", "matrix3d(…)") as [a, b, c, d, e, f]. */
  function parseMatrix(value) {
    const v = String(value || '').trim();
    const m = /^matrix(3d)?\(([^)]*)\)$/.exec(v);
    if (!m) return [1, 0, 0, 1, 0, 0];
    const n = m[2].split(',').map(num);
    return m[1] ? [n[0], n[1], n[4], n[5], n[12], n[13]] : n.slice(0, 6);
  }

  /** A computed `transform-origin` ("640px 360px 0px") as [x, y]. */
  function parseOrigin(value, w = 0, h = 0) {
    const parts = String(value || '').trim().split(/\s+/);
    if (parts.length < 2) return [w / 2, h / 2];
    return parseTranslate(`${parts[0]} ${parts[1]}`, w, h);
  }

  const rot = (deg, [x, y]) => {
    const r = (deg * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    return [x * c - y * s, x * s + y * c];
  };
  // The signed shortest turn from a to b, in (-180, 180].
  const turn = (a, b) => {
    let d = (b - a) % 360;
    if (d > 180) d -= 360;
    if (d <= -180) d += 360;
    return d;
  };
  const round = (v, f = 1000) => Math.round(v * f) / f;

  /**
   * What the browser drew, for one element. `chain` is the element's own computed values first, then each ancestor's
   * up to (not including) the slide's <section>: { rotate, scale, transform }. `box` is the element's own layout
   * size, `rect` its bounding client rect, and `own` its own computed translate, rotate, scale, transform and
   * transform-origin.
   */
  function describe({ rect, box, own, ancestors = [] }) {
    const [w, h] = box;
    const matrix = parseMatrix(own.transform);
    const ownRotate = parseRotate(own.rotate);
    const ownScale = parseScale(own.scale);
    const matrixAngle = (Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI;
    const matrixScale = Math.hypot(matrix[0], matrix[1]) || 1;
    let ancRotate = 0;
    let ancScale = 1;
    for (const a of ancestors) {
      const m = parseMatrix(a.transform);
      ancRotate += parseRotate(a.rotate) + (Math.atan2(m[1], m[0]) * 180) / Math.PI;
      const [sx, sy] = parseScale(a.scale);
      ancScale *= Math.sqrt(Math.abs(sx * sy)) * (Math.hypot(m[0], m[1]) || 1);
    }
    return {
      cx: rect.left + rect.width / 2,
      cy: rect.top + rect.height / 2,
      w, h,
      angle: ancRotate + ownRotate + matrixAngle,
      visW: w * Math.abs(ownScale[0]) * matrixScale * ancScale,
      visH: h * Math.abs(ownScale[1]) * matrixScale * ancScale,
      ancRotate, ancScale,
      translate: parseTranslate(own.translate, w, h),
      rotate: ownRotate,
      scale: ownScale,
      matrix,
      origin: parseOrigin(own.transformOrigin, w, h),
    };
  }

  /** Whether Reveal's own morph would get this pair wrong: it is turned, and its turn, place or size changes. */
  function needsTurn(from, to, revealScale = 1) {
    if (!(Math.abs(from.angle) > EPS_ANGLE || Math.abs(to.angle) > EPS_ANGLE)) return false;
    if (Math.abs(turn(to.angle, from.angle)) > EPS_ANGLE) return true;
    const moved = Math.hypot(from.cx - to.cx, from.cy - to.cy) / revealScale > EPS_PX;
    const sized = Math.abs(from.visW - to.visW) > EPS_PX || Math.abs(from.visH - to.visH) > EPS_PX;
    return moved || sized;
  }

  /**
   * Keyframes for the new element's own translate, rotate and scale, so it starts exactly where the old one was
   * (centre, visible size and angle) and ends as drawn. Pure: `from` and `to` come from describe().
   */
  function plan(from, to, revealScale = 1) {
    const d = turn(to.angle, from.angle);
    const rotateFrom = to.rotate + d;
    const sx = to.visW ? from.visW / to.visW : 1;
    const sy = to.visH ? from.visH / to.visH : 1;
    const scaleFrom = [to.scale[0] * sx, to.scale[1] * sy];
    // The centre's move, in the parent's own (unturned, unscaled) coordinates.
    const screen = [(from.cx - to.cx) / revealScale, (from.cy - to.cy) / revealScale];
    const local = rot(-to.ancRotate, screen).map((v) => v / (to.ancScale || 1));
    // Where the box centre sits after transform, relative to the origin; turning and scaling about a non-centre
    // origin also moves the centre, so the start translate makes up for it.
    const [a, b, c, dd, e, f] = to.matrix;
    const p = [to.w / 2 - to.origin[0], to.h / 2 - to.origin[1]];
    const v = [a * p[0] + c * p[1] + e, b * p[0] + dd * p[1] + f];
    const at = (deg, [kx, ky]) => rot(deg, [v[0] * kx, v[1] * ky]);
    const end = at(to.rotate, to.scale);
    const start = at(rotateFrom, scaleFrom);
    const translateFrom = [to.translate[0] + local[0] + end[0] - start[0], to.translate[1] + local[1] + end[1] - start[1]];
    const kf = (t, r, s) => ({ translate: `${round(t[0])}px ${round(t[1])}px`, rotate: `${round(r)}deg`, scale: `${round(s[0], 1e5)} ${round(s[1], 1e5)}` });
    return [kf(translateFrom, rotateFrom, scaleFrom), kf(to.translate, to.rotate, to.scale)];
  }

  // --- browser ---------------------------------------------------------------------------------------------------

  function measure(el) {
    const cs = getComputedStyle(el);
    const box = 'offsetWidth' in el ? [el.offsetWidth, el.offsetHeight] : [el.clientWidth, el.clientHeight];
    const ancestors = [];
    for (let p = el.parentElement; p && p.tagName !== 'SECTION'; p = p.parentElement) {
      const pc = getComputedStyle(p);
      ancestors.push({ rotate: pc.rotate, scale: pc.scale, transform: pc.transform });
    }
    return describe({
      rect: el.getBoundingClientRect(),
      box,
      own: { translate: cs.translate, rotate: cs.rotate, scale: cs.scale, transform: cs.transform, transformOrigin: cs.transformOrigin },
      ancestors,
    });
  }

  const pending = new WeakMap(); // to-slide → [{ el, keyframes }]

  /**
   * For Reveal's autoAnimateMatcher: takes over the pairs that turn (see needsTurn) and returns the pairs for Reveal,
   * with those set to fade styles only. Call with the matcher's `this` (Reveal's auto-animate controller).
   */
  function adjust(pairs, controller) {
    if (typeof getComputedStyle !== 'function') return pairs;
    const revealScale = controller?.Reveal?.getScale?.() || 1;
    const plans = [];
    let toSlide = null;
    for (const pair of pairs) {
      let from;
      let to;
      try { from = measure(pair.from); to = measure(pair.to); } catch { continue; }
      if (!needsTurn(from, to, revealScale)) continue;
      pair.options = { ...(pair.options || {}), translate: false, scale: false, styles: STYLES };
      plans.push({ el: pair.to, keyframes: plan(from, to, revealScale) });
      toSlide = toSlide || pair.to.closest('section');
    }
    if (toSlide) pending.set(toSlide, plans);
    return pairs;
  }

  /** Plays the planned turns when Reveal starts a Magic Move. */
  function install(reveal) {
    if (!reveal || typeof reveal.on !== 'function') return;
    reveal.on('autoanimate', (event) => {
      const toSlide = event.toSlide || event.data?.toSlide;
      const plans = toSlide && pending.get(toSlide);
      if (!plans) return;
      pending.delete(toSlide);
      const config = reveal.getConfig();
      const seconds = parseFloat(toSlide.dataset.autoAnimateDuration) || config.autoAnimateDuration || 1;
      const easing = toSlide.dataset.autoAnimateEasing || config.autoAnimateEasing || 'ease';
      for (const { el, keyframes } of plans) {
        el.animate(keyframes, { duration: seconds * 1000, easing });
      }
    });
  }

  root.MagicMoveRotation = { parseRotate, parseScale, parseTranslate, parseMatrix, parseOrigin, describe, needsTurn, plan, measure, adjust, install, turn };
})(globalThis);
