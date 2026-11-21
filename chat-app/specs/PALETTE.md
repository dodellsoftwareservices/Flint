# Palette — dark Monokai with BMW Zandvoort Blue

This replaces every colour decision in earlier specs (including the hex values in
`SPEC.md` "The mode switch" and `specs/A-…` "The composer" — keep their sizes, radii and
layout, swap the colours for these tokens). All colours live as CSS variables on `:root` in
`public/styles.css`; no other hex literals anywhere in CSS or JS except inside this block.

Hard rule from the owner: **no yellow, amber or orange anywhere** — not in chrome, not in
badges, not in syntax highlighting. Monokai's yellow and orange are therefore dropped and
their roles are taken by Zandvoort Blue and its tints.

```css
:root {
  /* surfaces — Monokai's olive-black family */
  --bg-0: #1e1f1c;   /* sidebar, deepest */
  --bg-1: #272822;   /* main background (Monokai bg) */
  --bg-2: #2f3029;   /* cards, composer, popovers */
  --bg-3: #3e3d32;   /* hover, active tile, selected row (Monokai line highlight) */
  --bg-4: #49483e;   /* pressed, selection */
  --border: #3b3c35;
  --border-strong: #5a5b50;

  /* text */
  --fg: #f8f8f2;         /* Monokai foreground */
  --fg-dim: #cfcfc2;
  --fg-muted: #a6a699;
  --fg-faint: #75715e;   /* Monokai comment */

  /* accent — BMW Zandvoort Blue (a light, solid, slightly grey sky blue) */
  --accent: #6aa9de;
  --accent-hover: #86bbe8;
  --accent-press: #4f8fc6;
  --accent-soft: rgba(106, 169, 222, 0.16);   /* tinted backgrounds, selected chips */
  --accent-line: rgba(106, 169, 222, 0.45);   /* focus rings, active borders */
  --on-accent: #10202e;                       /* text/icons on an accent fill */

  /* Monokai signal colours (yellow and orange intentionally absent) */
  --pink: #f92672;     /* keywords; also destructive hover */
  --green: #a6e22e;    /* success, "free", connected */
  --cyan: #66d9ef;     /* types, info */
  --purple: #ae81ff;   /* numbers, constants */
  --red: #f0707d;      /* errors, warnings, failed checks — a readable soft red */
  --red-soft: rgba(240, 112, 125, 0.14);
  --green-soft: rgba(166, 226, 46, 0.12);

  --shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
}
```

Where the accent goes: the send button when there is something to send (fill `--accent`,
glyph `--on-accent`), primary buttons, the active tab underline, focus rings
(`outline: 2px solid var(--accent-line)`), links, checkboxes/sliders (`accent-color`), the
selected row marker in pickers, the stack-icon badge, the streaming cursor, the text
selection colour (`::selection { background: var(--accent-soft) }`).
Where it does NOT go: large fills, body text, the mode-switch tiles (those stay neutral:
container `--bg-0` with `--border`, active tile `--bg-3`, icons `--fg-muted` / `--fg`).

Composer card: `background: var(--bg-2); border: 1px solid var(--border)`; focus-within
`border-color: var(--border-strong)`. Disabled send: `background: var(--bg-4)`, glyph `--fg-faint`.
User bubble: `--bg-3`. Warnings use `--red`, never a warm colour. "free"/"local" badges:
`--green` text on `--green-soft`. Capability badges: `--fg-muted` text, `--border` outline.

## Syntax highlighting

Do not load a highlight.js stock theme (`/vendor/highlight.css` is removed from
`index.html`; the route may stay). Define the theme in `styles.css`:

| token classes | colour |
| --- | --- |
| `.hljs` | `color: var(--fg); background: var(--bg-0)` |
| `.hljs-comment, .hljs-quote, .hljs-meta` | `--fg-faint`, italic |
| `.hljs-keyword, .hljs-selector-tag, .hljs-literal, .hljs-tag .hljs-name, .hljs-deletion` | `--pink` |
| `.hljs-string, .hljs-regexp, .hljs-addition, .hljs-attr, .hljs-template-string` | `--accent-hover` (blue takes Monokai's yellow role) |
| `.hljs-title, .hljs-title.function_, .hljs-section, .hljs-selector-id, .hljs-selector-class` | `--green` |
| `.hljs-type, .hljs-built_in, .hljs-class .hljs-title, .hljs-title.class_` | `--cyan` |
| `.hljs-number, .hljs-symbol, .hljs-bullet, .hljs-variable.constant_` | `--purple` |
| `.hljs-params, .hljs-variable, .hljs-property` | `--fg-dim` |
| `.hljs-emphasis` italic · `.hljs-strong` bold | |

Inline `code`: `background: var(--bg-3); color: var(--fg)`.

Light theme (Round D) is a separate token block; until then the app is dark only.
