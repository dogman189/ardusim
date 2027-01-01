# Install / Update / Uninstall — Design

## Intent
Make `ardusim` installable with a single `curl | bash` command on Linux and macOS, and give installed users `update` and `uninstall` commands.

## Goals
- One-command install for Linux and macOS.
- `ardusim update` and `ardusim uninstall` (CLI subcommands) plus equivalent installer-script actions.
- Re-runnable/idempotent install (update-in-place).
- Clear, safe handling of system prerequisites (`node` >= 26, `npm`, `avr-gcc` toolchain).

## Non-goals
- Auto-installing system packages with `sudo` (installer instructs; does not silently escalate).
- Publishing to npm or building standalone binaries (Node SEA/pkg).
- Windows support.
- Auto-installing Node.js or avr-gcc.

## Constraints
- Node ESM CLI (`bin` -> `dist/cli.js`), runtime dep `avr8js`; vendored core at `vendor/arduino-core/` resolved relative to package root (`src/compile.ts` uses `ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")`), so `dist/` + `vendor/` must stay together.
- `dist/` is gitignored; source install must build (`npm install && npm run build`, requires devDeps).
- Real runtime prereq for compilation: `avr-gcc`, `avr-g++`, `avr-objcopy`, `avr-size` on PATH.
- No releases/CI; GitHub default branch is `2026-12-31-ardusim` (no `main`). Repo: `https://github.com/dogman189/ardusim`.

## Approaches considered
1. **Shell installer script (chosen).** `install.sh` fetched via curl; clones/downloads source to a user-owned prefix, builds, symlinks `ardusim`. Honest about node/avr-gcc prereqs and preserves the vendored-core layout.
2. **npm global install / publish.** Rejected: not published, and "curl command" was the ask; would also need the package to be resolvable.
3. **Standalone binary (Node SEA/bun).** Rejected: heavy/fiddly for a Node+native-toolchain wrapper and would complicate the vendored-core + avr-gcc model.

## Design

### Installer (`install.sh`, repo root)
- Invocation:
  - Install (default): `curl -fsSL https://raw.githubusercontent.com/dogman189/ardusim/2026-12-31-ardusim/install.sh | bash`
  - Update: `curl -fsSL .../install.sh | bash -s -- update`
  - Uninstall: `curl -fsSL .../install.sh | bash -s -- uninstall`
- Env/config: `ARDUSIM_HOME` (default `$HOME/.ardusim`), `ARDUSIM_BIN_DIR` (default `$HOME/.local/bin`), `ARDUSIM_REF` (default `2026-12-31-ardusim`), `ARDUSIM_REPO` (default `https://github.com/dogman189/ardusim.git`).
- Platform: supports macOS and Linux (`uname -s`); refuses others with a clear message.
- Prereq checks: `node` (>= 26 major), `npm`; `git` preferred (clone/pull) with curl/tar fallback for source fetch. Missing prereqs -> clear message + exit 1.
- Install/update flow: fetch source into `$ARDUSIM_HOME` (git clone or pull/reset to ref; or tarball download/extract), run `npm install` then `npm run build`, `chmod +x dist/cli.js`, symlink `$ARDUSIM_BIN_DIR/ardusim` -> `$ARDUSIM_HOME/dist/cli.js`, mkdir bin dir as needed. Record metadata (home, bin dir, ref, repo) in `$ARDUSIM_HOME/.install.json` (or similar) for update/uninstall.
- avr-gcc check: after install, verify `avr-gcc`/`avr-g++`/`avr-objcopy`/`avr-size`. If missing, print exact per-platform install commands (macOS/Homebrew tap+install; Debian/Ubuntu apt; Fedora dnf; Arch pacman) and exit nonzero with "ardusim installed, but avr-gcc toolchain is missing" (so the CLI is installed but the user gets a clear next step). No automatic sudo.
- Uninstall flow: read recorded metadata when present (fall back to defaults), remove `$ARDUSIM_BIN_DIR/ardusim` symlink if it points to the install, remove `$ARDUSIM_HOME`, print what was removed. Safe/idempotent (missing paths are not errors).
- Idempotent: re-running install updates in place.

### CLI (`src/cli.ts`, `src/usage.ts`)
- Add `ardusim update` and `ardusim uninstall` subcommands.
- `update`: locates the installer (`$ARDUSIM_HOME/install.sh` when present, else falls back to running the curl install command for the recorded/default ref) and execs it with `update`; propagates exit code. Prints a clear error if not a script-installed layout.
- `uninstall`: locates and execs the installer with `uninstall` (same resolution). As a fallback when no installer is found but default paths exist, remove default install dir + symlink with a confirmation-free, explicit message.
- `--help`/usage text updated to list `update` and `uninstall`.

### README (`README.md`)
- Lead with the single curl install command (macOS + Linux), plus update/uninstall commands.
- Keep manual setup as an alternative.
- Note avr-gcc prerequisite and the platform-specific commands the installer prints.

## Calls made (builder defaults)
- Install location defaults to `~/.ardusim` + `~/.local/bin` (no sudo). Overridable via env.
- Git clone preferred; tarball fallback keeps "curl install" working without git for the fetch itself (but git is still the easiest path; script will require either git or curl+tar).
- Installer does NOT auto-install avr-gcc (instructs only).
- Default ref in script/README is `2026-12-31-ardusim` because that is the repo's current default branch.
- `ardusim update/uninstall` delegate to the installer script so there is one source of truth.

## Verification
- `bash -n install.sh` (syntax).
- `npm run build` / `npm test` pass.
- Manual smoke (local): run installer against local dir/ref logic where feasible; run `node dist/cli.js --help` shows new commands; run `install.sh uninstall` against a temp HOME.
