// Deck theme runtime, shared by the editor, the live presenter, the generated index.html and theme/build.mjs.
// A classic script (no import/export) so index.html can load it from file://; ES modules import it for its
// side effect. It defines globalThis.DeckThemeRuntime and reads palette data from globalThis.DECK_THEME.
(function (root) {
  'use strict';
  const SLIDE_W = 1280;

  // ---- Colour: WCAG 2 contrast, as in design/palette-data.js ----
  const normHex = (v) => {
    let s = String(v || '').trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(s)) s = s.split('').map((c) => c + c).join('');
    return /^[0-9a-f]{6}$/i.test(s) ? `#${s.toUpperCase()}` : null;
  };
  let probe;
  // Any CSS colour to #RRGGBB (alpha ignored). Hex works everywhere; other syntaxes need a browser canvas.
  const hexOf = (color) => {
    const hex = normHex(color);
    if (hex || typeof document === 'undefined' || !color) return hex;
    probe ||= document.createElement('canvas').getContext('2d');
    probe.fillStyle = '#010203';
    probe.fillStyle = String(color);
    const v = probe.fillStyle;
    if (v === '#010203' && String(color).trim().toLowerCase() !== '#010203') return null;
    if (v.startsWith('#')) return normHex(v);
    const m = v.match(/[\d.]+/g);
    return m ? '#' + m.slice(0, 3).map((n) => Math.round(Number(n)).toString(16).padStart(2, '0')).join('').toUpperCase() : null;
  };
  const lum = (hex) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  // The deck's existing dark threshold (on-dark / on-light classes).
  const isDark = (color) => { const hex = hexOf(color); return Boolean(hex) && lum(hex) < 0.32; };

  // Mix two #RRGGBB colours, t of the way from a to b (as theme/build.mjs does for placeholders).
  const mix = (a, b, t) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('').toUpperCase();
  const accentFill = (p) => {
    if (!p) return null;
    if (p.a3) return normHex(p.a3);
    const a1 = normHex(p.a1);
    const a2 = normHex(p.a2);
    return a1 && a2 ? mix(a1, a2, 0.45) : null;
  };

  // The palette jig's ground() algorithm: text is whichever of paper and ink contrasts most; the label is the
  // first accent at 3.5:1 or more (else the text colour); auto marks are accents at 1.5:1 or more, most
  // contrasting first, then the text colour. Small marks prefer Accent 3 (or the 4-colour mixed fill) when
  // distinct from the ground at 1.5:1 or more, else fall back to marks[0]. Accents equal to the ground are skipped.
  function colours(bg, palette = root.DECK_THEME?.palette) {
    const ground = hexOf(bg);
    if (!ground || !palette) return null;
    const fg = [palette.paper, palette.ink].sort((a, b) => ratio(b, ground) - ratio(a, ground))[0];
    const acs = ['a1', 'a2', 'a3'].map((k) => palette[k] && normHex(palette[k])).filter((c) => c && c !== ground);
    const label = acs.find((c) => ratio(c, ground) >= 3.5) || fg;
    const marks = [...acs.filter((c) => ratio(c, ground) >= 1.5).sort((a, b) => ratio(b, ground) - ratio(a, ground)), fg];
    const a3 = accentFill(palette);
    const smallMark = a3 && a3 !== ground && ratio(a3, ground) >= 1.5 ? a3 : marks[0];
    return { bg: ground, fg, label, mark: marks[0], smallMark, marks, dark: lum(ground) < 0.32 };
  }

  function pickSmallMark(choice, c, mark, palette) {
    if (choice === 'match') return mark;
    const slot = !choice || choice === 'a3' ? accentFill(palette) : normHex(palette?.[choice]);
    return slot && slot !== c.bg && ratio(slot, c.bg) >= 1.5 ? slot : mark;
  }

  function resolveSlot(slot, data = root.DECK_THEME, roleKey = 'content') {
    if (typeof slot !== 'string' || !SLOTS.includes(slot)) return null;
    const p = data?.palette || {};
    return p[slot] || p.a1 || data?.roles?.[roleKey]?.bg || p.paper || null;
  }

  // ---- Custom backgrounds ----
  // Role defaults are static classes and CSS. A custom ground (or a palette slot token on data-background-slot)
  // gets its colours here, in every view, so the generated deck and the editor use one algorithm. An unusable
  // colour falls back to the role's ground. Per-slide var(--theme-...) overrides on --slide-label and
  // --slide-small-mark (from slide.style.labelColor / smallMarkColor) are preserved.
  function applyCustom(section, data = root.DECK_THEME) {
    if (!section.classList.contains('custom-bg')) return;
    const rawSlot = (section.dataset.backgroundSlot || '').trim().toLowerCase();
    const slot = SLOTS.includes(rawSlot) ? rawSlot : null;
    const raw = slot ? resolveSlot(slot, data, section.dataset.themeRole) : section.dataset.backgroundColor;
    const valid = Boolean(raw) && (typeof CSS === 'undefined' ? Boolean(hexOf(raw)) : CSS.supports('color', raw));
    const c = valid && colours(raw, data.palette);
    const keepLabel = /^var\(--theme-/.test((section.style.getPropertyValue?.('--slide-label') || '').trim());
    const keepSmallMark = /^var\(--theme-/.test((section.style.getPropertyValue?.('--slide-small-mark') || '').trim());
    section.classList.remove('custom-bg', 'on-dark', 'on-light');
    for (const v of ['--slide-bg', '--slide-fg', '--slide-mark']) section.style.removeProperty(v);
    if (!keepLabel) section.style.removeProperty('--slide-label');
    if (!keepSmallMark) section.style.removeProperty('--slide-small-mark');
    if (!c) {
      const role = data.roles[section.dataset.themeRole] || data.roles.content;
      section.dataset.backgroundColor = role.bg;
      section.classList.add(role.dark ? 'on-dark' : 'on-light');
      return;
    }
    if (slot) section.dataset.backgroundColor = c.bg;
    section.classList.add('custom-bg', c.dark ? 'on-dark' : 'on-light');
    section.style.setProperty('--slide-bg', raw);
    section.style.setProperty('--slide-fg', c.fg);
    if (!keepLabel) section.style.setProperty('--slide-label', c.label);
    section.style.setProperty('--slide-mark', c.mark);
    if (!keepSmallMark) {
      const smallMark = pickSmallMark(data?.smallMark || 'a3', c, c.mark, data.palette);
      section.style.setProperty('--slide-small-mark', smallMark);
    }
  }

  // ---- Keep marks clear of text (the jig's clearText) ----
  // Hides any mark within 16px at 1920 (10.67px at 1280) of a rendered line of text, or of a media block.
  // Needs the section laid out; works at any scale. Returns the number hidden.
  const BLOCKS = '.media, .media-frame, .custom-html';
  function clearMarks(section, data = root.DECK_THEME) {
    const marks = [...section.querySelectorAll('.theme-marks > .theme-mark')];
    marks.forEach((m) => m.classList.remove('is-cleared'));
    if (!marks.length) return 0;
    const k = section.getBoundingClientRect().width / SLIDE_W;
    if (!k) return 0;
    const pad = (data?.marks?.clearPad ?? 16 * (2 / 3)) * k;
    const text = [];
    // Text and media wrappers (.slide-copy, .media-pair) are measured by their children, so a short line of text
    // doesn't claim its whole block. Visually hidden copy (text-hidden layouts) is skipped.
    const items = [];
    for (const el of section.children) {
      if (el.classList.contains('slide-copy') || el.classList.contains('media-pair')) {
        if (!el.classList.contains('is-hidden')) items.push(...el.children);
      } else if (el.classList.contains('ft-inline')) {
        items.push(...el.querySelectorAll('h1, h2, h3, p, img, svg, video, [data-ft-clear]'));
      } else items.push(el);
    }
    for (const el of items) {
      if (el.classList.contains('theme-decor') || el.classList.contains('notes')) continue;
      if (el.matches(BLOCKS) || el.matches('img, svg, video, [data-ft-clear]')) { text.push(el.getBoundingClientRect()); continue; }
      const range = document.createRange();
      range.selectNodeContents(el);
      text.push(...range.getClientRects());
    }
    const hit = (a, b, inset) => a.left + inset < b.right + pad && a.right - inset > b.left - pad && a.top + inset < b.bottom + pad && a.bottom - inset > b.top - pad;
    let n = 0;
    for (const m of marks) {
      if (m.classList.contains('has-box')) continue;
      const r = m.getBoundingClientRect();
      if (text.some((t) => t.width && hit(r, t, r.width * 0.14))) { m.classList.add('is-cleared'); n++; }
    }
    return n;
  }

  // ---- Deck colour schemes (deck.theme) ----
  // deck.theme = { preset?, palettes?: { preset: { slot: '#RRGGBB' } }, grounds?: { role: slot | '#RRGGBB' } },
  // all optional and absent when the deck uses the approved default (theme/spec.json). Legacy `palette` (a flat
  // slot map for the active preset) is still accepted on input and normalized into `palettes[preset]`.
  // theme.py mirrors PRESETS, normalizeDeckTheme(), resolveDeckTheme(), schemePalette() and themeVars();
  // tests/test_theme.py compares them.
  const SLOTS = ['paper', 'ink', 'a1', 'a2', 'a3'];
  const SMALL_MARK_CHOICES = ['match', ...SLOTS];
  const SLOT_LABELS = { paper: 'Paper', ink: 'Ink', a1: 'Accent 1', a2: 'Accent 2', a3: 'Accent 3' };
  const pal = (paper, ink, a1, a2, a3) => (a3 ? { paper, ink, a1, a2, a3 } : { paper, ink, a1, a2 });
  // The curated palettes from design/palette-data.js. "default" takes its colours from theme/spec.json.
  const PRESETS = {
    default: { name: 'Walnut & sage', palette: null },
    clay: { name: 'Clay & sage', palette: pal('#ECE2CC', '#2E211B', '#9E4F26', '#9CB9B7', '#C7935B') },
    pine: { name: 'Pine & lichen', palette: pal('#ECE9DD', '#22271F', '#44513D', '#A8AF8A', '#B98B47') },
    aubergine: { name: 'Aubergine & ochre', palette: pal('#ECE6E0', '#29252B', '#54465A', '#9E9AA8', '#C29548') },
    stone: { name: 'Stone & rust', palette: pal('#E6E1D6', '#26231F', '#A4472B', '#B5AD9C') },
    oxblood: { name: 'Oxblood & cream', palette: pal('#EFE4CF', '#2A1D1B', '#6E2420', '#C9A66B', '#7E9EA3') },
    slate: { name: 'Slate & clay', palette: pal('#E9E6DF', '#1F2428', '#3F5566', '#B8643F', '#C9B99A') },
    olive: { name: 'Mustard & olive', palette: pal('#F1E7C9', '#2B2718', '#5E5A2C', '#B8932F', '#8A4B2E') },
    walnut: { name: 'Walnut & teal', palette: pal('#EDE3D0', '#2B201A', '#673C34', '#5D8E99', '#998731') },
    desert: { name: 'Wet clay & pollen', palette: pal('#F2EBDD', '#2E2A22', '#894C29', '#E0A85A', '#666A57') },
  };
  // Grounds per role, from the jig's rhythms. "default" is the approved rhythm in theme/spec.json.
  const INTROS = ['title', 'section', 'transition'];
  const rhythm = (intro, rest) => Object.fromEntries(['title', 'section', 'content', 'diagram', 'transition'].map((r) => [r, INTROS.includes(r) ? intro : rest]));
  const RHYTHMS = {
    default: { name: 'Default', grounds: null },
    dark: { name: 'Dark intros', grounds: rhythm('ink', 'paper') },
    colour: { name: 'Colour intros', grounds: rhythm('a1', 'paper') },
    inverse: { name: 'Dark content', grounds: rhythm('paper', 'ink') },
    soft: { name: 'Soft intros', grounds: rhythm('a2', 'paper') },
    light: { name: 'Light', grounds: rhythm('paper', 'paper') },
  };
  const STRICT_HEX = /^#[0-9a-f]{6}$/i;
  const isGround = (v) => SLOTS.includes(v) || (typeof v === 'string' && STRICT_HEX.test(v));
  const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const presetPalette = (key, base = root.DECK_THEME) => (PRESETS[key]?.palette || base.palette);
  const defaultGrounds = (base) => Object.fromEntries(base.roleOrder.map((r) => [r, base.spec?.roles?.[r]?.ground || base.roles[r].ground]));
  const rhythmGrounds = (key, base = root.DECK_THEME) => ({ ...(RHYTHMS[key]?.grounds || defaultGrounds(base)) });

  // ---- Per-tone grain tuning (deck.theme.grain) ----
  // Independent controls for light slides (.on-light) and dark slides (.on-dark).
  const GRAIN_SIDES = ['light', 'dark'];
  const GRAIN_BLENDS = ['soft-light', 'multiply', 'normal'];
  const GRAIN_TINTS = SLOTS;
  const GRAIN_BASE_TILE = 256 * (2 / 3); // 170.6667px at 1280x720 (matches theme/build.mjs)
  const GRAIN_RANGES = { amount: [0, 100], light: [0, 100], scale: [50, 250] };
  const grainRound = (v, places = 1) => {
    const f = 10 ** places;
    return Math.floor(v * f + 0.5) / f + 0;
  };
  const grainNum = (v, places = 4) => String(grainRound(v, places));
  const isGrainNum = (v, [lo, hi]) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

  function grainDefaults(base = root.DECK_THEME) {
    const g = base?.spec?.grain || {};
    const amount = typeof g.amount === 'number' ? g.amount : 30;
    const light = typeof g.light === 'number' ? Math.floor(amount * g.light + 0.5) / 100 : 10.8;
    const blend = GRAIN_BLENDS.includes(g.blend) ? g.blend : 'soft-light';
    const tint = GRAIN_TINTS.includes(g.tint) ? g.tint : 'a1';
    const lightTint = GRAIN_TINTS.includes(g.lightTint) ? g.lightTint : 'paper';
    return { amount, light, blend, tint, lightTint, scale: 100 };
  }

  function normalizeGrainSide(side, defs) {
    if (!isObject(side)) return null;
    const out = {};
    if (isGrainNum(side.amount, GRAIN_RANGES.amount)) {
      const v = grainRound(side.amount, 1);
      if (v !== defs.amount) out.amount = v;
    }
    if (isGrainNum(side.light, GRAIN_RANGES.light)) {
      const v = grainRound(side.light, 1);
      if (v !== defs.light) out.light = v;
    }
    if (GRAIN_BLENDS.includes(side.blend) && side.blend !== defs.blend) out.blend = side.blend;
    if (GRAIN_TINTS.includes(side.tint) && side.tint !== defs.tint) out.tint = side.tint;
    if (GRAIN_TINTS.includes(side.lightTint) && side.lightTint !== defs.lightTint) out.lightTint = side.lightTint;
    if (isGrainNum(side.scale, GRAIN_RANGES.scale)) {
      const v = grainRound(side.scale, 1);
      if (v !== defs.scale) out.scale = v;
    }
    return Object.keys(out).length ? out : null;
  }

  function normalizeGrain(grain, base = root.DECK_THEME) {
    if (!isObject(grain)) return null;
    const defs = grainDefaults(base);
    const out = {};
    for (const side of GRAIN_SIDES) {
      const n = normalizeGrainSide(grain[side], defs);
      if (n) out[side] = n;
    }
    return Object.keys(out).length ? out : null;
  }

  function resolveGrain(grain, palette, base = root.DECK_THEME) {
    const defs = grainDefaults(base);
    const norm = normalizeGrain(grain, base) || {};
    const out = {};
    for (const side of GRAIN_SIDES) {
      const s = { ...defs, ...(norm[side] || {}) };
      out[side] = {
        ...s,
        darkColour: palette[s.tint] || palette.a1,
        lightColour: palette[s.lightTint] || palette.paper,
      };
    }
    return out;
  }

  function grainVars(tuning) {
    const out = [];
    for (const side of GRAIN_SIDES) {
      const g = tuning[side];
      out.push(
        [`--grain-${side}-scale`, `${grainNum(GRAIN_BASE_TILE * (g.scale / 100), 4)}px`],
        [`--grain-${side}-dark-tint`, g.darkColour],
        [`--grain-${side}-dark-opacity`, grainNum(g.amount / 100, 4)],
        [`--grain-${side}-blend`, g.blend],
        [`--grain-${side}-light-tint`, g.lightColour],
        [`--grain-${side}-light-opacity`, grainNum(g.light / 100, 4)],
      );
    }
    return out;
  }

  // The smallest equivalent deck.theme, or null for the default: unknown or invalid parts are dropped, hex is
  // upper case, legacy `palette` is folded into `palettes[preset]`, and anything equal to what each preset or
  // the default rhythm already gives is left out.
  function normalizeDeckTheme(theme, base = root.DECK_THEME) {
    if (!isObject(theme)) return null;
    const out = {};
    const preset = Object.prototype.hasOwnProperty.call(PRESETS, theme.preset) ? theme.preset : 'default';
    if (preset !== 'default') out.preset = preset;
    const palettes = {};
    const givenPalettes = isObject(theme.palettes) ? theme.palettes : null;
    const legacyPalette = isObject(theme.palette) ? theme.palette : null;
    for (const key of Object.keys(PRESETS)) {
      const source = {
        ...(key === preset && legacyPalette ? legacyPalette : {}),
        ...(isObject(givenPalettes?.[key]) ? givenPalettes[key] : {}),
      };
      const from = presetPalette(key, base);
      const edited = {};
      for (const k of SLOTS) {
        const v = source[k];
        if (typeof v === 'string' && STRICT_HEX.test(v) && v.toUpperCase() !== (from[k] || '').toUpperCase()) {
          edited[k] = v.toUpperCase();
        }
      }
      if (Object.keys(edited).length) palettes[key] = edited;
    }
    if (Object.keys(palettes).length) out.palettes = palettes;
    const fallback = defaultGrounds(base);
    const grounds = {};
    for (const r of base.roleOrder) {
      const v = theme.grounds?.[r];
      if (!isGround(v)) continue;
      const g = SLOTS.includes(v) ? v : v.toUpperCase();
      if (g !== fallback[r]) grounds[r] = g;
    }
    if (Object.keys(grounds).length) out.grounds = grounds;
    const grain = normalizeGrain(theme.grain, base);
    if (grain) out.grain = grain;
    if (typeof theme.smallMark === 'string' && SMALL_MARK_CHOICES.includes(theme.smallMark) && theme.smallMark !== 'a3') {
      out.smallMark = theme.smallMark;
    }
    return Object.keys(out).length ? out : null;
  }

  // The effective palette for any preset, applying that scheme's saved customisations over its built-in colours.
  function schemePalette(key, deckTheme, base = root.DECK_THEME) {
    const k = Object.prototype.hasOwnProperty.call(PRESETS, key) ? key : 'default';
    const normal = normalizeDeckTheme(deckTheme, base);
    const from = presetPalette(k, base);
    const edited = normal?.palettes?.[k] || {};
    const palette = {};
    for (const slot of SLOTS) {
      const v = normHex(edited[slot] || from[slot]);
      if (v) palette[slot] = v;
    }
    return palette;
  }

  // Resolve deck.theme against the generated default (DECK_THEME): palette, every role's ground, text, label,
  // mark and smallMark by the same contrast rules as theme/build.mjs, placeholder tints and grain tints. The result
  // has the shape of DECK_THEME, so applyCustom(), clearMarks() and themeOf() accept it. A ground naming a slot the
  // palette lacks (a3 in a four-colour palette) falls back to paper. `custom` is true when the active scheme's
  // rendered appearance differs from the approved default (saved edits on inactive presets alone leave `custom` false).
  function resolveDeckTheme(deckTheme, base = root.DECK_THEME) {
    const theme = normalizeDeckTheme(deckTheme, base) || {};
    const preset = theme.preset || 'default';
    const from = presetPalette(preset, base);
    const activeEdited = theme.palettes?.[preset] || {};
    const palette = {};
    for (const k of SLOTS) {
      const v = normHex(activeEdited[k] || from[k]);
      if (v) palette[k] = v;
    }
    const grounds = { ...defaultGrounds(base), ...theme.grounds };
    const smallMarkChoice = theme.smallMark || 'a3';
    const spec = base.spec || {};
    const primary = spec.shapes?.set?.[0];
    const markKey = spec.shapes?.look?.[primary]?.colour || 'auto';
    const roles = {};
    for (const role of base.roleOrder) {
      const g = grounds[role];
      const c = colours(SLOTS.includes(g) ? palette[g] || palette.paper : g, palette);
      const mark = markKey !== 'auto' && palette[markKey] && ratio(palette[markKey], c.bg) >= 1.2 ? palette[markKey] : c.marks[0];
      const smallMark = pickSmallMark(smallMarkChoice, c, mark, palette);
      roles[role] = { ground: g, bg: c.bg, fg: c.fg, label: c.label, mark, smallMark, dark: c.dark, use: base.roles[role].use };
    }
    const placeholders = {};
    for (const [k, v] of Object.entries(spec.placeholders || {})) {
      const accent = palette[v.accent] || palette.a2 || palette.a1;
      placeholders[k] = { bg: mix(palette.paper, accent, v.tint / 100), edge: mix(accent, palette.ink, v.edge / 100) };
    }
    const grain = { dark: palette[spec.grain?.tint] || palette.a1, light: palette[spec.grain?.lightTint] || palette.paper };
    const grainTuning = resolveGrain(theme.grain, palette, base);
    const custom = preset !== 'default'
      || Object.keys(activeEdited).length > 0
      || Boolean(theme.grounds && Object.keys(theme.grounds).length > 0)
      || Boolean(theme.grain)
      || Boolean(theme.smallMark);
    return {
      ...base, preset, name: PRESETS[preset].name, custom, smallMark: smallMarkChoice,
      palette, grounds, roles, placeholders, grain, grainTuning,
    };
  }

  // CSS custom properties for a resolved theme, in a fixed order. css/slides.css maps --role-* onto each role's
  // --slide-* colours, and grain tints onto .theme-grain, inside any element marked data-deck-theme.
  // Diagrams (assets/diagrams/*.svg, via css/slides.css --diag-*) also get a third accent that always exists
  // (a four-colour palette mixes one from a1 and a2, so the default palette's a3 never leaks in) and, for each
  // accent, the text colour (paper or ink) that contrasts most with it.
  const onColour = (c, p) => [p.paper, p.ink].sort((a, b) => ratio(b, c) - ratio(a, c))[0];
  function themeVars(t) {
    const out = SLOTS.filter((k) => t.palette[k]).map((k) => [`--theme-${k}`, t.palette[k]]);
    const a3 = accentFill(t.palette);
    out.push(['--theme-a3-fill', a3]);
    for (const [k, c] of [['a1', t.palette.a1], ['a2', t.palette.a2], ['a3', a3]]) out.push([`--theme-on-${k}`, onColour(c, t.palette)]);
    out.push(['--ink', t.palette.ink]);
    for (const k of ['visual', 'demo']) {
      if (t.placeholders[k]) out.push([`--${k}`, t.placeholders[k].bg], [`--${k}-edge`, t.placeholders[k].edge]);
    }
    out.push(['--grain-dark', t.grain.dark], ['--grain-light', t.grain.light]);
    if (t.grainTuning) out.push(...grainVars(t.grainTuning));
    for (const r of t.roleOrder) {
      const c = t.roles[r];
      out.push(
        [`--role-${r}-bg`, c.bg],
        [`--role-${r}-fg`, c.fg],
        [`--role-${r}-label`, c.label],
        [`--role-${r}-mark`, c.mark],
        [`--role-${r}-small-mark`, c.smallMark],
      );
    }
    return out;
  }
  const varNames = (base) => [...SLOTS.map((k) => `--theme-${k}`), ...themeVars(resolveDeckTheme(null, base)).map(([k]) => k)];

  // Apply deck.theme live under rootEl (the editor's #app, or <html> in the presenter and generated deck): the
  // colour variables, then every rendered section's ground, contrast class and custom-ground colours. Without a
  // deck.theme the variables are removed and css/theme.css applies. Returns the resolved theme.
  function applyDeckTheme(rootEl, deckTheme, base = root.DECK_THEME) {
    const t = resolveDeckTheme(deckTheme, base);
    for (const name of varNames(base)) rootEl.style.removeProperty(name);
    if (t.custom) {
      for (const [k, v] of themeVars(t)) rootEl.style.setProperty(k, v);
      rootEl.dataset.deckTheme = t.preset;
    } else {
      delete rootEl.dataset.deckTheme;
    }
    const sections = [...rootEl.querySelectorAll('section.theme')];
    if (rootEl.matches?.('section.theme')) sections.push(rootEl);
    for (const s of sections) {
      if (s.classList.contains('custom-bg')) { applyCustom(s, t); continue; }
      const role = t.roles[s.dataset.themeRole] || t.roles.content;
      s.dataset.backgroundColor = role.bg;
      s.classList.remove('on-dark', 'on-light');
      s.classList.add(role.dark ? 'on-dark' : 'on-light');
    }
    return t;
  }

  root.DeckThemeRuntime = {
    normHex, hexOf, lum, ratio, isDark, accentFill, colours, resolveSlot, applyCustom, clearMarks,
    SLOTS, SMALL_MARK_CHOICES, SLOT_LABELS, PRESETS, RHYTHMS, presetPalette, schemePalette, rhythmGrounds, normalizeDeckTheme, resolveDeckTheme, themeVars, applyDeckTheme,
    GRAIN_SIDES, GRAIN_BLENDS, GRAIN_TINTS, GRAIN_RANGES, grainDefaults, normalizeGrain, resolveGrain,
  };
})(globalThis);
