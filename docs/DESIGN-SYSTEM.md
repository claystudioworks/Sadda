# Design System — Darwin UI (canonical)

> Source: [Context7 `surajmandalcell/darwin-ui`](https://context7.com/surajmandalcell/darwin-ui)
> Fetched: 2026-10-07 via `llms.txt?tokens=50000` (53k-token snapshot also pulled
> at `tokens=10000`). Library: `@pikoloo/darwin-ui@^2.1.0` (macOS-inspired,
> TypeScript + Tailwind CSS + Framer Motion, glass-morphism aesthetic).
> Darwin docs site: https://darwin-ui.mandalsuraj.com/docs/components/sidebar

Darwin UI is the **single source of truth** for generic UI. Do not introduce
new bespoke duplicates of components Darwin already ships. App-specific
wrappers are allowed only where Darwin lacks required props, and must carry
a header comment pointing back here.

## 1. Setup (per Context7 `GETTING_STARTED` / `README`)

```tsx
// src/main.tsx — entry point
import '@pikoloo/darwin-ui/styles.css';   // precompiled Darwin CSS, required
import { configureAnimations } from '@pikoloo/darwin-ui';

// Animation config lives at startup, NEVER inside a component
// (_autodocs/animation-config.md). Synced with the reduce-motion pref;
// runtime toggles re-sync in applyDisplayPrefs().
if (localStorage.getItem('sadda_reduce_motion') !== 'true') {
  // defaults are fine — call only to opt out
} else {
  configureAnimations({ enabled: false });
}
```

```tsx
// src/App.tsx — provider nesting (overlay-context.md, toast.md)
import { OverlayProvider, ToastProvider } from '@pikoloo/darwin-ui';

<OverlayProvider>      {/* required for Modal/Dialog/overlay hooks */}
  <ToastProvider>      {/* required for useToast() */}
    {/* app */}
  </ToastProvider>
</OverlayProvider>
```

Notes:

- App imports from `@pikoloo/darwin-ui` resolve to `src/lib/darwinUi.ts` in Vite, Vitest, and TypeScript. Add component exports there from the package's individual entry points, not from its root barrel. The Bun patch exposes the existing overlay provider separately so dialogs share the original context without importing the whole kit. Recheck that patch when upgrading Darwin UI.
- `src/components/icons/sfSymbolDefinitions.ts` imports only the icons used in Sadda. Use those individual entry points rather than the SF Symbols package root; the Bun patch exposes them without changing any glyphs.
- `src/input.css` keeps `@source "../node_modules/@pikoloo/darwin-ui"` so
  Tailwind v4 compiles Darwin's utility classes.
- `useToast()` (Darwin) is available globally via `ToastProvider`. The custom
  `MacOSNotificationContainer` / `NotificationContext` banners are a separate,
  app-specific system (native-style banners) — both coexist; do not rebuild
  toasts by hand.
- `useOverlay()` requires a component inside `OverlayProvider` (never outside).

## 2. Component map

| Need | Use | Notes |
| --- | --- | --- |
| Button (+ `.Icon/.Link/.Ghost/.Outline/.Destructive`, `loading`, `leftIcon`, `fullWidth`, `iconOnly`, `glass`) | `import { Button } from '@pikoloo/darwin-ui'` | The unused local implementation was removed; use Darwin for generic buttons. |
| Tabs (`value`/`onValueChange`, `TabsList`, `TabsTrigger` with `icon`, `TabsContent`, `glass`) | `src/components/ui/Tabs.tsx` | This is the canonical implementation in `JamModal`, `PlaylistModal`, `QueuePanel`, `ProfilePage`, and `SettingsPage`; it scopes the animation ID and avoids dangling panel references. |
| Sidebar | `import { Sidebar as DarwinSidebar } from '@pikoloo/darwin-ui'` | `src/components/Sidebar.tsx` flattens app routes onto `items` + `activeItem`; `"Settings"` label must stay literal (Darwin reserves it for the bottom section). |
| Modal / Dialog | `Modal`, `Dialog*` from Darwin | `ConfirmDialog`, `JamModal`, `PlaylistModal`, `UpdaterModal`, etc. already use Darwin `Modal`/`Button`/`Input`. |
| Input / Search / Password | `Input`, `SearchInput` (+ `Input.Password`, `Input.Search`) | Auth + Jam + Settings already on Darwin `Input`/`Checkbox`/`Switch`/`Badge`. |
| Tooltip / Popover / Dropdown | `Tooltip*`, `Popover*`, `DropdownMenu*`, `Floating` | `Topbar`, `WindowControls`, `PlayerBar` already canonical. |
| Select (single/multi, `searchable`, `showTags`, `glass`, `maxDisplayCount`) | **App-specific** `src/components/ui/Select.tsx` | Darwin's `Select` lacks `size`, `leftIcon`, `triggerClassName`/`dropdownClassName`, option `icon` (needed by `EqualizerPanel`, `OnboardingBio`). Migrate when Darwin reaches parity. |
| Compact Settings text fields, native selects, and ranges | `src/components/views/settings/SettingsControls.tsx` | Shared by credentials, crossfade, normalization, playback speed, output device, and size preferences. Each control requires an accessible name. |
| Playlist artwork and built-in fallbacks | `src/components/common/PlaylistArtwork.tsx` | Home, Library, and Playlist Detail use one implementation for covers, Liked Songs, Downloaded Tracks, and initial tiles. The existing `Art` module still owns image loading. |
| Anchored toolbar menus | `src/components/common/PopoverMenu.tsx` | Playlist Detail sort and more actions share the same menu surface and item. Right-click context menus retain their separate positioning and submenu behavior. |
| Missing and failed view actions | `src/components/common/RecoveryButton.tsx` | Not Found, missing playlist, and error views use one primary/secondary action shape. |
| Track row actions | `src/components/TrackRow.tsx` | Artwork play is a named button with keyboard access; the small like action uses the shared `hit-expand` target rule. |
| Detail page Play/Pause action | `src/components/common/PagePlayButton.tsx` | Album, Songs, and Track pages share the same compact labeled control. Circular transport actions continue to use `PlayButton`. |
| Podcast show tile | `src/components/common/PodcastShowCard.tsx` | Search, featured, and category shelves share artwork, title, subtitle, and hover treatment. The tile is one named keyboard-accessible action. |
| Profile metric | `src/components/common/StatCard.tsx` | The four profile totals share one label, value, and supporting-text hierarchy. |
| Textarea (`size` sm/md/lg, `glass`, `autoResize`) | **App-specific** `src/components/ui/Textarea.tsx` | Darwin's `Textarea` lacks `size`/`glass` (needed by `OnboardingBio`, `PlaylistModal`, `BugReportModal`). Migrate on parity. |
| Context menu | **App-specific** `src/components/ui/ContextMenu.tsx` (+ `context-menu/*`) | Domain menus (track/playlist/album/artist). Darwin's generic `ContextMenu` is for plain right-click targets — do not conflate. |
| Charts / Upload / Window / Avatar / Progress / Slider / Table / Switch / Badge / Card / Alert / Skeleton / Reveal | Darwin | Import from `@pikoloo/darwin-ui` when needed; several (`Slider`, `Switch`, `Badge`, `Card`, `Progress`, `Avatar`) already in use. |

## 3. Tokens (single source: `src/input.css`)

Every design value is declared **once**, in the `@theme static` block of
`src/input.css`. Tailwind v4 turns each entry into utilities, and the
same names are readable as CSS variables (`var(--color-ink)`) for the
rare inline style that has to be dynamic. Never write the raw value in
markup; add a token instead.

Colours derive from the daisyUI theme blocks (`silk` light, `black`
dark, `SaddaDark` boot theme) in the same file, so every theme gets every
token. The only per-theme overrides are the translucent tints and the
link blue, set on `[data-theme="black"]` (the same scope as the `dark:`
variant, which follows the in-app theme toggle, not the OS).

### 3.1 Colour

| Token | Utility examples | Light (silk) | Dark (black) | Use for |
| --- | --- | --- | --- | --- |
| `canvas` | `bg-canvas` | base-100 `#FFFFFF` | `#18181B` | app background |
| `surface` | `bg-surface` | base-200 `#F4F4F5` | `#232327` | cards, panels, popovers (`.card-surface` paints the same colour) |
| `surface-hover` | `bg-surface-hover`, `hover:bg-surface-hover` | base-300 `#E4E4E7` | `#3F3F46` | row/button hover, chips |
| `surface-active` | `bg-surface-active` | 50/50 base-200·300 | 50/50 | selected row |
| `surface-prompt` | `bg-surface-prompt` | base-200 | base-200 | search highlight, prompts |
| `sidebar` | `bg-sidebar` | content 5% over base-100 | same | sidebar column |
| `ink` | `text-ink`, `fill-ink`, `bg-ink` | base-content `#1D1D1F` | `#FFFFFF` | primary text and icons |
| `ink-muted` | `text-ink-muted` | content 70% | content 70% | secondary text |
| `ink-faint` | `text-ink-faint`, `placeholder-ink-faint` | content 64% | content 64% | tertiary text; still AA (4.5:1) on canvas/surface/surface-hover |
| `line` | `border-line`, `bg-line` | content 10% | content 10% | hairlines, dividers |
| `tint` | `bg-tint`, `border-tint` | `rgb(0 0 0 / 5%)` | `rgb(255 255 255 / 5%)` | translucent row fill / border (replaces `x-black/5 dark:x-white/5`) |
| `tint-strong` | `hover:bg-tint-strong`, `border-tint-strong` | black 10% | white 10% | stronger translucent fill (replaces the `/10` pairs) |
| `settings-control` / `settings-control-line` | `bg-settings-control`, `border-settings-control-line` | black 20% / black 5% | black 20% / white 10% | compact native controls in Settings |
| `playlist-liked-end`, `playlist-download-start/end`, `artwork-ink` | gradient and text utilities | fixed artwork palette | fixed artwork palette | built-in playlist tiles and initial fallback |
| `primary` | `bg-primary`, `text-primary`, `from-primary` | `#FF0436` | `#FF0436` | brand red (daisyUI) |
| `primary-hover` | `hover:bg-primary-hover` | `#E0032F` | `#E0032F` | pressed/hover brand |
| `secondary` | `to-secondary` | `#FF4E6B` | `#FF4E6B` | brand gradient end (daisyUI) |
| `danger` | `text-danger`, `bg-danger` | `#FF453A` | `#FF453A` | destructive text/badges (see open decision 2) |
| `link` | `text-link`, `ring-link/30`, `border-link` | `#0b63ce` (5.9:1 on white) | `#419CFF` (macOS dark linkColor) | links, selection, drag targets, text-field focus |
| `focus` | used by the global ring | = primary | = primary | keyboard focus ring |
| `blue-500/600` | `bg-blue-500` | `#0b63ce` / `#0a56b4` | same | darwin-ui's default button blue, darkened for AA |
| `info/success/warning/error` | daisyUI | Apple system colours | dark variants | daisyUI components only |

Legacy aliases (`--ink`, `--ink-muted`, `--ink-faint`, `--line`,
`--bg-base`, `--bg-card`, `--bg-hover`, `--bg-active`, `--bg-prompt`,
`--bg-sidebar`, `--bg-surface`, `--accent-red`, `--accent-purple`,
`--now-playing`, `--slider-fill`, `--accent-gradient*`) still exist in
`:root` and point at the tokens. Use them only inside dynamic inline
styles; never give them values of their own.

#### Accent roles

Each colour has one job, as in macOS where controls take the system
accent and the app's tint marks its own content:

| Role | Colour | Examples |
|---|---|---|
| Selection, on-states, primary actions | system blue (`bg-blue-500`, `text-link`) | sidebar active item, segmented controls, Switch "on", primary buttons, selected checkmarks, followed state |
| Brand and playback | `primary` red | play button, now-playing indicator, Liked Songs art |
| Status only | `success` / `warning` / `error` | connected dot, "Copied", sync result, error banners |
| Destructive | `danger` | delete, remove |

Never use green for a control or a selected state, and never use red
for selection. A third-party brand colour (Spotify green, SoundCloud
orange) may appear in that service's logo or name, not on Sadda's
buttons.

### 3.2 Type

| Token | Utility | Size | Notes |
| --- | --- | --- | --- |
| `--text-4xs` | `text-4xs` | 0.5625rem (9px) | |
| `--text-3xs` | `text-3xs` | 0.625rem (10px) | |
| `--text-2xs` | `text-2xs` | 0.6875rem (11px) | badges, meta rows |
| Tailwind | `text-xs` / `text-sm` / `text-base` … | 12 / 14 / 16px … | |
| `--text-xs-plus` | `text-xs-plus` | 0.8125rem (13px) | between xs and sm |
| `--text-sm-plus` | `text-sm-plus` | 0.9375rem (15px) | between sm and base |
| `--text-2xl-plus` | `text-2xl-plus` | 1.75rem (28px) | album, playlist and track page titles |

The custom sizes set font-size only (no paired line-height), exactly like
the `text-[Nrem]` literals they replaced. All are rem, so the font-scale
preference (`--sadda-font-scale`, 85–120%) reaches them.

> `cn()` uses tailwind-merge, which only recognises t-shirt sizes
> (`2xs`, `3xs`, `4xs` are fine). It would read `text-xs-plus`,
> `text-sm-plus` and `text-2xl-plus` as colours and drop one if a `text-<colour>` follows in
> the same `cn()` call. Put those two in a plain string, as every current
> use does.

Families (`font-*` utilities and same-named classes):
`font-text` (body, the default), `font-display` / `font-special`
(headings), `font-numeral` (SF Pro Rounded + tabular figures, for
durations and counts), `font-arabic`. Text styles:
`.apple-large-title`, `.apple-title-1..3`, `.apple-body`,
`.apple-subhead`, `.apple-caption`.

**Arabic.** Under `[dir="rtl"]` or `:lang(ar)` the body switches to
`--font-text-ar` (SF Arabic → Tajawal) and headings to
`--font-special-ar`, both with `!important`, so components need no
Arabic-specific font classes. Use `font-arabic` / `.font-text-ar` only
for an Arabic run inside an LTR page; `.font-numeral-ar` for numerals in
Arabic copy. Tajawal is loaded from Google Fonts in `input.css`.

### 3.3 Radius

| Utility | Value | Use for |
| --- | --- | --- |
| `rounded` | 4px | dots, tiny controls |
| `rounded-tile` | 6px | square artwork tiles, compact Play/Shuffle page buttons |
| `rounded-lg` | 8px | badges, chips |
| `rounded-control` | 10px | rows, buttons, inputs (the default control shape) |
| `rounded-xl` / `rounded-2xl` | 12 / 16px | menus / cards and panels |
| `rounded-full` | pill | pills, avatars, round buttons |

Modals/sheets keep their own 18–22px (`rounded-[18px]` and similar, see
§3.8). No `rounded-sm` / `rounded-md`.

### 3.4 Elevation

`shadow-popover` (`0 20px 50px rgb(0 0 0 / .6)`) for menus and popovers,
`shadow-overlay` (`0 25px 60px rgb(0 0 0 / .8)`) for full overlays,
`shadow-artwork` (`0 20px 40px -10px rgb(0 0 0 / .7)`) for the lifted 270px
artwork card on playlist, album and track pages;
Tailwind's `shadow-sm…2xl` for everything in-flow.

### 3.5 Motion

`--ease-out-expo` (`cubic-bezier(0.16, 1, 0.3, 1)`, utility
`ease-out-expo`) is the one enter/settle curve; every keyframe animation
in `input.css` uses it. `--duration-theme` (0.3s) is the theme-switch
fade. Framer-motion timings stay in `src/lib/animation-config.ts`, which
delegates to Darwin (`getDuration`/`getSpring`/`getTransition`) and keeps
the audit-mandated `EASE`, `dialogPanel`, `popoverDown`/`popoverUp`.
Exactly ONE animation per purpose (see `AUDIT-ANIMATIONS-2026-10-06.md`).
Product decisions that stay: the playing row shows a **static** play
icon (no bounce bars), and the player's buffering ring is static.
`prefers-reduced-motion` and the in-app *Reduce motion* toggle
(`html.sadda-rm`) both switch animation off globally.

Press feedback: `active:scale-98` (`scale-97` for small icon buttons).

### 3.6 Z tiers

Strict order, do not invent levels. Local stacking inside a component
uses Tailwind's `z-10 … z-50`; anything that escapes its component uses:

| Utility | z-index | Use for |
| --- | --- | --- |
| `z-fullscreen` | 90 | fullscreen player |
| `z-menu` | 9999 | context menus |
| `z-submenu` | 10000 | context sub-menus |
| `z-modal` | 99999 | modals, dialogs, palettes |
| `z-system` | 999999 | notifications, access screen, intro (topmost) |

darwin-ui's `Modal` takes its stacking from the CSS variable `--z-modal`
(inline `z-index: var(--z-modal)`, no class fallback), so `:root` keeps
`--z-modal: 99999` next to the `z-modal` utility. Remove the variable and
every darwin modal (Jam, shortcuts, …) renders under the shell. The Jam
Playwright suite fails if that happens. (darwin also reads `--z-alert`,
`--z-toast` and `--z-fullscreen`; they have never been defined here, so
those surfaces stack by DOM order.)

### 3.7 Spacing and layout

Tailwind's 4px spacing scale for everything inside a component. Page
gutters are responsive custom properties in `:root`:
`--page-padding-x` (20 → 24 → 32px at 640/1024px),
`--page-padding-y` (24 → 28 → 32px) and `--grid-gap` (20px), consumed
by `.page-container` / `.view-container` and `.hero-full-bleed`.

### 3.8 Shared primitives

One class per repeated visual concept (Tailwind `@utility`, so variants
work). Compose them with utilities; never paste their expansion back
into markup.

| Class | Expands to | Used by |
| --- | --- | --- |
| `eyebrow` | `text-xs font-semibold text-ink-muted` (sentence case, no tracking) | settings section labels (`eyebrow font-semibold`), onboarding/auth step labels |
| `panel-header` | `flex items-center justify-between pb-4 border-b border-tint` | settings and equalizer panel headers |
| `panel` | `rounded-2xl p-6 space-y-5` | settings panel bodies, always with `.card-surface` |
| `page-title` | `text-3xl sm:text-4xl font-bold text-ink tracking-tight` | Library, Podcasts, Settings and catalogue page headings |
| `.card-surface` | surface background, **no border** | any solid card. It sets `border: none` unlayered, so border utilities on the same element do nothing |
| `.hit-expand` | invisible 5px pad around the box | icon buttons below 24×24 (WCAG 2.5.8) |

### 3.9 RTL

The app sets `dir="rtl"` on `<html>` for Arabic. Write direction-aware
spacing with **logical** utilities so one class list works both ways:
`ms-*`/`me-*` (not `ml`/`mr`), `ps-*`/`pe-*`, `start-*`/`end-*` (not
`left`/`right`), `border-s`/`border-e`, `rounded-s-*`/`rounded-e-*`,
`text-start`/`text-end`. Keep physical sides only for things that must
not mirror (media transport icons, progress fill, waveform). Use
`rtl:` only when a logical utility cannot express it (for example
`rtl:-scale-x-100` on a directional chevron). Popovers anchored with
`left-0` must switch side for RTL. At the time of writing the
components use 173 logical and 163 physical direction utilities; convert
physical ones when you touch them and check the Arabic layout.

### 3.10 Utilities that are not tokens

- `cn()` — canonical export is Darwin's (`clsx` + `tailwind-merge`).
  `src/lib/utils.ts` re-exports it; keep the `@/lib/utils` import path.
- `glass` prop = frosted-glass affordance; prefer it over hand-rolled
  `backdrop-blur` where the component supports it.
- Hooks available from Darwin: `useMediaQuery`, `useIsMobile`, `useEscapeKey`,
  `useContactForm`, `useOverlay`, `useToast`, plus image utils
  (`validateImageFile`, `fileToBase64`, `cropAndResizeImage`) and `manrope`.

### 3.11 What is still hard-coded

Counted over `src/**/*.ts(x)` (tests excluded) after the token
migration (#13) and the mixed-style conversion (#23). "Before" is `main`
at the start of #13.

| Kind | Before | Now | What remains |
| --- | --- | --- | --- |
| Arbitrary Tailwind values (`x-[…]`) | 1491 | 224 | 133 layout sizes (`w-[87px]`, `max-w-[420px]`, `aspect-[1.75/1]`, `grid-cols-[…]`), 74 colours, 8 shadows, 6 font sizes, 3 radii |
| …of which colours | 985 | 74 | third-party brand colours (Last.fm `#D51007`, SoundCloud `#ff5500`/`#ff8844`, Spotify `#1DB954`, macOS window dots), a few one-off overlay greys |
| `style={{…}}` objects | 524 | 150 | mostly dynamic (widths, transforms, artwork palettes, virtualiser offsets) |
| …reading a token var | 368 | 4 | the four listed below; every other mixed style is now a token class plus a minimal runtime style |
| Hex literals in TS/TSX | 411 | 191 | brand and artwork palettes, SVG gradients, the equalizer |
| Arbitrary z-index | 15 | 0 | |
| Raw palette greys (`text-neutral-*`, `zinc`, `gray`) | 197 | 196 | fullscreen/lyrics overlays that sit on artwork; 17 are `text-neutral-500` and may fail AA on dark surfaces |
| Unpaired `black/N` or `white/N` | 669 | 403 | mostly text and fills on top of artwork, where the theme does not apply |

**Inline styles that still read a token, on purpose.** Converting these to
a class would change what is rendered, so they stay inline (#23 rule: if a
conversion changes output, leave it and note it here):

1. `SearchView` top-result "View …" button: the inline `borderColor` /
   `background` currently beat `hover:border-ink-faint`, so that hover
   never shows. A class would switch it on.
2. `PlayerBar` next-in-queue preview: the inline `background` beats
   `hover:bg-surface-hover`. Same reason.
3. `QueuePanel` End/Leave Jam button: the inline `background`/`color` beat
   `hover:bg-red-500/10 hover:text-red-400`. Same reason.
4. `QueuePanel` join code: `fontFamily: var(--font-numeral)` without the
   tabular digits that the `.font-numeral` class also applies, so the
   class would change digit widths.

Things the #23 conversion found and kept render-identical:

- `--accent-now-playing` and `--card-surface` were never defined. The
  `SearchView` headings that used the first resolved to the inherited
  colour, so they now simply inherit; the palette modal used the
  `--bg-card` fallback, now `bg-surface`.
- `var(--accent, #0A84FF)` always resolved to its fallback. It is now the
  `eq-accent` theme colour (`text-eq-accent`, `bg-eq-accent`,
  `border-eq-accent`), used only by the equalizer.
- Inline `fontFamily` on `SearchInput` was dead code: the global
  `input { font-family: … !important }` rules always won. Removed.

## 3a. Accessibility rules

- **Focus.** Keyboard focus always shows a 2px `--color-focus` outline
  with a 2px offset (`:focus-visible` in `@layer base`); mouse focus
  shows nothing. Do not add `outline-none` to a button. A component that
  draws its own indicator may use `focus-visible:outline-none` with a
  `focus-visible:ring-*`, but darwin-ui's faint blue ring is overridden
  by the app ring. Text fields in a styled wrapper show focus on the
  wrapper (`focus-within:border-link`).
- **Contrast.** Text uses `ink`, `ink-muted` or `ink-faint` (all ≥ 4.5:1
  on canvas, surface and surface-hover in both themes) or `link`.
  White on brand red is 3.96:1 and red text on light surfaces 3.1–3.9:1;
  those are a pending brand decision, not a pattern to copy.
- **Targets.** Interactive controls are at least 24×24 px, or carry
  `.hit-expand`, or sit 24px apart (WCAG 2.5.8).
- **Guards.** `ui-tests/a11y.spec.ts` checks contrast on five screens,
  names, dialogs, scroll regions, target sizes and (since #13) that every
  control reached with Tab shows a visible focus indicator in light and
  dark.

### Open decisions (owner)

1. Brand red `#FF0436` with white text (3.96:1) and as small text on
   light surfaces (3.1–3.9:1) fails AA. Options: darker red for text-size
   uses, larger/bolder text, or accept.
2. `danger` (`#FF453A` everywhere) and daisyUI `error` (`#FF3B30` light /
   `#FF453A` dark) are two tokens for one concept. Merge onto `error`?
3. darwin-ui Tooltip still injects `aria-expanded` on non-interactive
   spans (axe `aria-allowed-attr`, 2 nodes per screen).
4. The `SaddaDark` boot theme does not trigger `dark:` utilities or the
   dark tint/link overrides; it shows for a moment before the saved theme
   applies.

## 4. Maintenance rules

### Shared layout rules

`media-grid`, `media-grid-5`, and `profile-media-grid` own the repeated
responsive card columns. `page-heading-row` owns the repeated page title row.
`auth-card` composes with `card-surface` for authentication and onboarding;
`metadata-input` owns the compact edit form fields. These utilities live in
`src/input.css`, so spacing changes have one source.

Keyboard focus uses one visible ring across the shell, including Darwin
sidebar rows and station cards. The search clear control may meet the 24px
target directly or through `hit-expand`; the browser accessibility suite
checks either valid layout.

The local Tabs remain canonical. The installed Darwin tabs reuse one animation
ID across instances and set `aria-controls` for panels that are not mounted;
the local implementation avoids both issues while preserving the existing
selection animation.

1. New generic UI → Darwin first. Check Context7/the installed
   `dist/*.d.ts` before building custom.
2. No new `src/components/ui/*` duplicates of Darwin components.
3. App-specific extensions keep a header comment naming the missing Darwin
   props + the consumers, so the migration trigger is obvious.
4. Provider order stays `OverlayProvider > ToastProvider > app`. Never call
   `useOverlay()`/`useToast()` outside their providers.
5. Never call `configureAnimations()` inside a component.
6. Re-fetch Context7 (`llms.txt`) when upgrading `@pikoloo/darwin-ui` and
   update the component map above.
7. No raw colours, radii, font sizes, shadows or z-indexes in markup:
   use a token from §3, or add one to the `@theme` block first. Third-party
   brand colours and dynamic values (artwork palettes, measured sizes) are
   the exceptions.
8. Inline `style` only for values computed at runtime.

## 5. Verification

```bash
bun run typecheck
bunx --no-install oxlint src/components/Sidebar.tsx src/main.tsx src/App.tsx src/lib/utils.ts src/lib/animation-config.ts
bun run build
bun run check                              # tsrs + Oxlint + Vitest
bunx --no-install playwright test ui-tests/a11y.spec.ts  # axe contrast, names, focus rings, targets
```
