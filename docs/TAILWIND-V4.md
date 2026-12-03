# Tailwind CSS v4 — canonical setup (desktop app)

The Sadda desktop app uses **Tailwind v4** through `@tailwindcss/vite`.
There is no `tailwind.config.js` or separate CSS build step.

## Source of truth

- **`src/input.css`** is the single source. It starts with
  `@import "tailwindcss";` and extends the theme via `@theme`, plus a custom
  `@custom-variant dark` that ties the `dark:` variant to the in-app
  `data-theme="black"` toggle (not the OS setting). Edit this file — never
  edit the built output.

## Build

`src/index.html` links to `src/input.css`. Vite compiles it on demand during
`bun run dev`, updates it as sources change, and emits a fingerprinted
stylesheet in `dist/assets/` during `bun run build`. No generated stylesheet
is checked into the repository.

## v4 vs v3 notes

- No `tailwind.config.js` or PostCSS config is needed.
- `@source` directives replace v3's `content` globs
  (`@source "../node_modules/@pikoloo/darwin-ui"` pulls in the component
  library's classes).
- `@plugin "daisyui"` loads the DaisyUI plugin the v4-native way.
- Theme tokens are CSS variables declared in `@theme` (e.g. `--font-sans`),
  which surface as `font-sans` utilities.