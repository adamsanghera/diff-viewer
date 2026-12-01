/**
 * Checks the shared palette (public/shared/styles/tokens.css) against WCAG
 * 2.x contrast in both themes, by reading the file: no browser.
 *
 * Contrast is (L1 + 0.05) / (L2 + 0.05), where L is a color's relative
 * luminance: the linearized sRGB channels weighted 0.2126 R, 0.7152 G,
 * 0.0722 B. Text needs 4.5:1 (WCAG 1.4.3). Every semantic and state color
 * is used as small text somewhere (chips, status letters, badges), so each
 * needs 4.5:1 too. Faint text is for placeholders and metadata, and draft
 * marks are borders, so those need the 3:1 of WCAG 1.4.11. A translucent
 * color is measured as it shows, composited onto what is under it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TOKENS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "shared", "styles", "tokens.css");

const BACKGROUNDS = ["--bg", "--bg-page", "--bg-sidebar"];
// Colors that are used as text somewhere, and the tinted background each also sits on (badges, buttons).
const TEXT_COLORS = {
  "--text": null,
  "--text-soft": null,
  "--link": null,
  "--accent": "--accent-soft",
  "--success": "--success-soft",
  "--warning": "--warning-soft",
  "--merged": "--merged-soft",
  "--danger": null,
  "--state-open": null,
  "--state-suggested": "--success-soft",
  "--state-outdated": "--warning-soft",
  "--state-turn": "--accent-soft",
};
// Fills that carry text, and that text.
const FILLS = {
  "--accent": "--on-accent",
  "--state-open": "--on-state-open",
  "--state-suggested": "--on-state-suggested",
  "--state-outdated": "--on-state-outdated",
  "--state-turn": "--on-state-turn",
};

/** The custom properties declared in the block that `selector` opens, by name. */
function declarations(css, selector) {
  const start = css.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `tokens.css has no ${selector} block`);
  const body = css.slice(start, css.indexOf("\n}", start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

const css = fs.readFileSync(TOKENS, "utf8");
const light = declarations(css, ":root");
const THEMES = { light, dark: { ...light, ...declarations(css, '[data-theme="dark"]') } };

/** [r, g, b, a] with channels 0-255 and alpha 0-1, for the color forms tokens.css uses. */
function parse(value, theme) {
  const ref = value.match(/^var\((--[\w-]+)\)$/);
  if (ref) return parse(theme[ref[1]], theme);
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1);
  const rgb = value.match(/^rgba?\(([^)]+)\)$/);
  if (rgb) {
    const [r, g, b, a = 1] = rgb[1].split(",").map(Number);
    return [r, g, b, a];
  }
  const mix = value.match(/^color-mix\(in srgb, (.+) (\d+)%, transparent\)$/);
  if (mix) {
    const [r, g, b, a] = parse(mix[1], theme);
    return [r, g, b, (a * Number(mix[2])) / 100];
  }
  throw new Error(`palette.test.mjs cannot read the color ${value}`);
}

function over([r, g, b, a], [br, bg, bb]) {
  return [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a)];
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The contrast of token `fore` shown on `backs`, a stack of tokens listed top first and ending in an opaque one, in `theme`. */
function contrast(theme, fore, ...backs) {
  const bottom = parse(theme[backs.at(-1)], theme);
  assert.equal(bottom[3], 1, `${backs.at(-1)} must be opaque to measure against`);
  const base = backs.slice(0, -1).reduceRight((under, token) => over(parse(theme[token], theme), under), bottom);
  const [l1, l2] = [luminance(over(parse(theme[fore], theme), base)), luminance(base)].sort((a, b) => b - a);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** Every pairing in `theme` under its minimum, as "fore on back is n:1, under m:1" lines. */
function failures(theme) {
  const found = [];
  const check = (minimum, fore, ...backs) => {
    const ratio = contrast(THEMES[theme], fore, ...backs);
    if (ratio < minimum) found.push(`${fore} on ${backs.join(" over ")} is ${ratio.toFixed(2)}:1, under ${minimum}:1`);
  };
  for (const back of BACKGROUNDS) {
    for (const [fore, tint] of Object.entries(TEXT_COLORS)) {
      check(4.5, fore, back);
      if (tint) check(4.5, fore, tint, back);
    }
    check(3, "--text-faint", back);
    check(3, "--state-draft", back);
  }
  for (const [fill, text] of Object.entries(FILLS)) check(4.5, text, fill);
  return found;
}

for (const theme of Object.keys(THEMES)) {
  test(`${theme}: every text color and comment state meets WCAG contrast where it shows`, () => {
    assert.deepEqual(failures(theme), []);
  });
}

test("the checker reads WCAG's reference points", () => {
  const theme = { "--black": "#000000", "--white": "rgb(255, 255, 255)", "--grey": "color-mix(in srgb, #000000 50%, transparent)" };
  assert.equal(contrast(theme, "--black", "--white").toFixed(1), "21.0");
  assert.equal(contrast(theme, "--white", "--white"), 1);
  assert.equal(contrast(theme, "--grey", "--white").toFixed(2), "3.98", "half-transparent black on white shows as rgb(127.5)");
});
