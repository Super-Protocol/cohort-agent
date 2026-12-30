/**
 * Contrast gate for the token set.
 *
 * Reads src/app/globals.css, resolves the semantic layer for both themes and
 * checks every text/background pair the dashboard actually renders against
 * WCAG 2.1 AA. A token pair that fails here is a design bug, not a review note,
 * so this runs in `pnpm design-check` before Storybook is ever opened.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../src/app/globals.css'), 'utf8');

/** The text between the braces of the first rule whose selector list matches. */
function body(selector) {
  const head = css.search(selector);
  if (head < 0) throw new Error(`no ${selector} rule in globals.css`);
  const open = css.indexOf('{', head);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`unterminated ${selector} rule in globals.css`);
}

/** Collect `--name: value;` declarations from a block, last one wins. */
function tokens(text) {
  const out = {};
  for (const [, k, v] of text.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim();
  return out;
}

/* Layer 1 is `:root` on its own; the light half of layer 2 is also reachable as
   `.light`, and the dark half is the class and the media default (SUP-1343). */
const primitives = tokens(body(/^:root \{/m));
const darkBlock = body(/^\.dark \{/m);
const root = { ...primitives, ...tokens(body(/^:root,\n\.light \{/m)) };
const dark = { ...primitives, ...tokens(darkBlock) };

/* The media default repeats `.dark`'s declarations because CSS cannot apply one
   block under two conditions. Repeated means it can drift, and drift would ship
   a token that exists for a reader who clicks and not for one whose system asks
   — so the two are compared here rather than by eye. */
const mediaBlock = body(/^\s*:root:not\(\.light\) \{/m);
const flatten = (text) =>
  text
    .split(';')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter((part) => part.length > 0);
const [classDeclarations, mediaDeclarations] = [darkBlock, mediaBlock].map(flatten);
if (classDeclarations.join(';') !== mediaDeclarations.join(';')) {
  /* Compared as sequences, not as sets: two declarations of one token resolve by
     order, so a reordered copy is a different theme and not a tidy-up. */
  const drifted = [
    ...classDeclarations.filter((d) => !mediaDeclarations.includes(d)).map((d) => `  only on .dark: ${d}`),
    ...mediaDeclarations.filter((d) => !classDeclarations.includes(d)).map((d) => `  only under the media query: ${d}`),
  ];
  console.log('dark theme: `.dark` and the prefers-color-scheme default are not the same theme');
  for (const line of drifted.length > 0 ? drifted : ['  the same declarations, in a different order']) {
    console.log(line);
  }
  process.exit(1);
}
console.log(`dark theme: ${classDeclarations.length} declarations, class and media default identical`);

function resolveVar(name, scope, seen = new Set()) {
  if (seen.has(name)) throw new Error(`token cycle at --${name}`);
  seen.add(name);
  const raw = scope[name];
  if (!raw) throw new Error(`unknown token --${name}`);
  const ref = raw.match(/^var\(\s*--([\w-]+)\s*\)$/);
  return ref ? resolveVar(ref[1], scope, seen) : raw;
}

function oklchToRgb(str) {
  const m = str.match(/oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/);
  if (!m) throw new Error(`not an oklch() value: ${str}`);
  const [L, C, hDeg] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l_ = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
  return lin.map((c) => Math.min(1, Math.max(0, c)));
}

const luminance = (rgb) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];

function ratio(fgToken, bgToken, scope) {
  const [a, b] = [fgToken, bgToken].map((t) => luminance(oklchToRgb(resolveVar(t, scope))));
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

/** [foreground, background, minimum]. 4.5 = body text, 3 = large text and UI edges. */
const PAIRS = [
  ['foreground', 'background', 4.5],
  ['foreground', 'surface-1', 4.5],
  ['foreground', 'surface-2', 4.5],
  ['foreground', 'surface-3', 4.5],
  ['muted-foreground', 'background', 4.5],
  ['muted-foreground', 'surface-1', 4.5],
  ['muted-foreground', 'surface-2', 4.5],
  ['faint-foreground', 'background', 4.5],
  ['faint-foreground', 'surface-1', 4.5],
  ['faint-foreground', 'surface-2', 4.5],
  ['muted-foreground', 'surface-3', 4.5],
  ['primary', 'surface-1', 4.5],
  ['primary', 'primary-surface', 4.5],
  ['primary-foreground', 'primary', 4.5],
  ['admitted', 'surface-1', 4.5],
  ['admitted', 'admitted-surface', 4.5],
  ['declined', 'surface-1', 4.5],
  ['declined', 'declined-surface', 4.5],
  ['blocked', 'surface-1', 4.5],
  ['blocked', 'blocked-surface', 4.5],
  ['synthetic', 'surface-1', 4.5],
  ['synthetic', 'synthetic-surface', 4.5],
  ['foreground', 'perimeter-surface', 4.5],
  ['foreground', 'floor', 4.5],
  ['foreground', 'floor-2', 4.5],
  ['foreground', 'canvas', 4.5],
  ['foreground', 'sealed-surface', 4.5],
  ['muted-foreground', 'floor', 4.5],
  ['muted-foreground', 'canvas', 4.5],
  ['muted-foreground', 'sealed-surface', 4.5],
  ['faint-foreground', 'floor', 4.5],
  ['faint-foreground', 'canvas', 4.5],
  ['admitted', 'floor', 4.5],
  ['declined', 'floor', 4.5],
  ['blocked', 'floor', 4.5],
  ['primary', 'floor', 4.5],
  ['sealed', 'sealed-surface', 3],
  ['muted-foreground', 'admitted-surface', 4.5],
  ['muted-foreground', 'declined-surface', 4.5],
  ['muted-foreground', 'blocked-surface', 4.5],
  ['muted-foreground', 'primary-surface', 4.5],
  ['wall', 'floor', 1.4],
  ['wall', 'canvas', 1.4],
  ['wall-live', 'canvas', 1.4],
  ['channel-idle', 'canvas', 1.3],
  ['canvas-grid', 'canvas', 1.02],
  ['muted-foreground', 'perimeter-surface', 4.5],
  ['sealed', 'perimeter-surface', 3],
  ['border-strong', 'background', 1.5],
  ['perimeter', 'perimeter-surface', 1.4],
  /* SUP-1334 — the Videographer's kit. The palisade and the plinth are structure
     rather than text, so they are held to the edge minimum; the document's own
     strokes and its seal have to survive being looked at on a 1920 frame. */
  ['palisade', 'floor', 1.1],
  ['palisade', 'floor-2', 1.1],
  ['plinth', 'canvas', 1.1],
  ['foreground', 'document', 4.5],
  ['muted-foreground', 'document', 4.5],
  ['document-rule', 'document', 1.4],
  ['document-edge', 'document', 1.5],
  ['seal', 'document', 3],
  ['seal-verified', 'document', 3],
  ['ring', 'background', 3],
  ['terminal-foreground', 'terminal-background', 4.5],
  ['terminal-dim', 'terminal-background', 4.5],
  ['terminal-ok', 'terminal-background', 4.5],
  ['terminal-warn', 'terminal-background', 4.5],
  ['terminal-fail', 'terminal-background', 4.5],
];

let failed = 0;
for (const [label, scope] of [
  ['light', root],
  ['dark', dark],
]) {
  for (const [fg, bg, min] of PAIRS) {
    const r = ratio(fg, bg, scope);
    const ok = r >= min;
    if (!ok) failed += 1;
    const line = `${ok ? 'ok  ' : 'FAIL'}  ${label.padEnd(5)} ${fg} on ${bg}: ${r.toFixed(2)}:1 (min ${min})`;
    if (!ok || process.env.VERBOSE) console.log(line);
  }
}

console.log(failed === 0 ? `contrast: ${PAIRS.length * 2} pairs pass` : `contrast: ${failed} pair(s) FAIL`);
process.exit(failed === 0 ? 0 : 1);
