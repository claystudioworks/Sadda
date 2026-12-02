# Tailwind CSS v4 — canonical setup (desktop app)

The Sadda desktop app runs **Tailwind v4** (`tailwindcss ^4.3.3`,
`@tailwindcss/cli`). There is **no `tailwind.config.js`** and no v3 `@tailwind/base`
pipeline — v4 is the only canonical setup.

## Source of truth

- **`src/input.css`** is the single source. It starts with
  `@import "tailwindcss";` and extends the theme via `@theme`, plus a custom
  `@custom-variant dark` that ties the `dark:` variant to the in-app
  `data-theme="black"` toggle (not the OS setting). Edit this file — never
  edit the built output.
- **`src/styles.css` is a BUILT artifact** — it is generated from
  `src/input.css` and must never be edited or committed. It is gitignored
  (`sadaaa/src/styles.css`).

## Build

```bash
npm run build:css     # tailwindcss -i ./src/input.css -o ./src/styles.css --minify
npm run watch:css     # same, but watch mode (paired with `pnpm dev`)
npm run build         # runs build:css first, then tsc && vite build
```

`index.html` loads only the compiled `./styles.css`; dev mode regenerates it
via `watch:css`. If a Tailwind class stops applying, rebuild `styles.css`
before anything else.

## v4 vs v3 notes

- No `tailwind.config.js` / `postcss.config` needed — the CLI compiles
  standalone.
- `@source` directives replace v3's `content` globs
  (`@source "../node_modules/@pikoloo/darwin-ui"` pulls in the component
  library's classes).
- `@plugin "daisyui"` loads the DaisyUI plugin the v4-native way.
- Theme tokens are CSS variables declared in `@theme` (e.g. `--font-sans`),
  which surface as `font-sans` utilities.