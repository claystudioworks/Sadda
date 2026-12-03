# Sadda desktop app

This directory contains the Tauri desktop application. Start with the [repository README](../README.md) for installation, build commands, architecture, and contribution guidelines.

Use [Bun](https://bun.sh/) (see `package.json` for the pinned version) to install dependencies and run the frontend tooling. No separate Node.js or npm installation is required. Desktop development still needs Rust and the [Tauri system prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
bun install --frozen-lockfile
bun run tauri dev
```

Run `bun run test` for DOM-free unit and integration tests with Bun’s native runner and per-file isolation, or `bun run check` to also run tsrs and Oxlint. Visual and accessibility checks are manual. Use `bun run build` to build the frontend; Vite compiles Tailwind automatically in dev and production.