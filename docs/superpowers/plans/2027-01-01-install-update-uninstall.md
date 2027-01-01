# Install / Update / Uninstall Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a single-command curl installer for Linux/macOS plus `ardusim update` and `ardusim uninstall` commands.

**Architecture:** A standalone `install.sh` (bash) is the single source of truth for install/update/uninstall; it installs to `~/.ardusim`, builds from source, symlinks `~/.local/bin/ardusim`, and records metadata. The CLI gains `update`/`uninstall` subcommands that delegate to that installer. README documents the curl one-liner.

**Tech Stack:** Bash (installer), Node.js/TypeScript ESM (CLI), node:test (tests).

**Spec:** `docs/superpowers/specs/2027-01-01-install-update-uninstall-design.md`

## Global Constraints

- Support Linux and macOS only; refuse other OSes with a clear message.
- Node >= 26 and npm required; do not auto-install Node or avr-gcc.
- Never run `sudo` automatically; missing avr-gcc => print exact platform commands and exit nonzero with a clear message.
- Default install ref is `2026-12-31-ardusim`; repo `https://github.com/dogman189/ardusim.git`.
- Keep `dist/` + `vendor/` together (compile.ts resolves vendor relative to package root).
- Installer is idempotent and safe to re-run; uninstall is idempotent.
- Do not break existing `run`/`compile`/`--help`/`--version` behavior.

## Review Focus

- `curl ... | bash -s -- uninstall` works when no install exists (no crash, clear no-op/exit 0).
- `ardusim update`/`uninstall` work when invoked via the symlink (resolve installer relative to the real script location, not cwd).
- Custom `ARDUSIM_HOME` / `ARDUSIM_BIN_DIR` are respected by install, metadata, and uninstall.
- Missing `avr-gcc` after install exits nonzero with platform-specific instructions (not silent success).
- Re-running install updates in place (does not fail on existing dir/symlink).

---

### Task 1: Installer script (`install.sh`)

**Files:**
- Create: `install.sh`
- Test: `test/install.test.ts`

**Interfaces:**
- Consumes: env `ARDUSIM_HOME` (default `$HOME/.ardusim`), `ARDUSIM_BIN_DIR` (default `$HOME/.local/bin`), `ARDUSIM_REF` (default `2026-12-31-ardusim`), `ARDUSIM_REPO` (default `https://github.com/dogman189/ardusim.git`).
- Produces: executable `install.sh` supporting actions `install` (default), `update`, `uninstall`; writes `$ARDUSIM_HOME/.install.json` with `{ "home", "binDir", "ref", "repo" }`; creates/removes `$ARDUSIM_BIN_DIR/ardusim` symlink -> `$ARDUSIM_HOME/dist/cli.js`.

- [ ] **Step 1: Write the failing test**

Create `test/install.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const INSTALL = join(process.cwd(), "install.sh");

function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync("bash", [INSTALL, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

test("install.sh --help prints usage and exits 0", () => {
  const r = run(["--help"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /install|update|uninstall/);
});

test("install.sh uninstall is idempotent and removes install dir + symlink", () => {
  const root = mkdtempSync(join(tmpdir(), "ardusim-inst-"));
  const home = join(root, "home", ".ardusim");
  const bin = join(root, "bin");
  mkdirSync(join(home, "dist"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(home, "dist", "cli.js"), "#!/usr/bin/env node\n");
  writeFileSync(join(home, ".install.json"), JSON.stringify({ home, binDir: bin, ref: "r", repo: "x" }));
  symlinkSync(join(home, "dist", "cli.js"), join(bin, "ardusim"));

  const r = run(["uninstall"], { ARDUSIM_HOME: home, ARDUSIM_BIN_DIR: bin });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(existsSync(home), false);
  assert.equal(existsSync(join(bin, "ardusim")), false);

  // second run is a no-op success
  const r2 = run(["uninstall"], { ARDUSIM_HOME: home, ARDUSIM_BIN_DIR: bin });
  assert.equal(r2.status, 0, r2.stderr + r2.stdout);
});

test("install.sh rejects unknown action", () => {
  const r = run(["bogus"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /unknown action|usage/i);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/install.test.ts`
Expected: FAIL (install.sh missing / not executable behavior).

- [ ] **Step 3: Implement `install.sh`**

Create `install.sh` (executable, `#!/usr/bin/env bash`, `set -euo pipefail`). Key behavior/structure (implement exactly these semantics):

```bash
#!/usr/bin/env bash
set -euo pipefail

ARDUSIM_HOME="${ARDUSIM_HOME:-$HOME/.ardusim}"
ARDUSIM_BIN_DIR="${ARDUSIM_BIN_DIR:-$HOME/.local/bin}"
ARDUSIM_REF="${ARDUSIM_REF:-2026-12-31-ardusim}"
ARDUSIM_REPO="${ARDUSIM_REPO:-https://github.com/dogman189/ardusim.git}"

log() { printf '%s\n' "ardusim: $*"; }
die() { printf '%s\n' "ardusim: error: $*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

usage() {
  cat <<'EOF'
Usage: install.sh [install|update|uninstall|--help]

Commands:
  install     Install ardusim (default). Re-running updates in place.
  update      Update an existing install.
  uninstall   Remove the ardusim install and symlink.

Environment:
  ARDUSIM_HOME     install dir (default: ~/.ardusim)
  ARDUSIM_BIN_DIR  symlink dir (default: ~/.local/bin)
  ARDUSIM_REF      git ref to install (default: 2026-12-31-ardusim)
  ARDUSIM_REPO     git repo URL (default: https://github.com/dogman189/ardusim.git)
EOF
}
```

- Action parsing: `action="${1:-install}"`; accept `--help|-h` => print usage, exit 0; reject anything not in `install|update|uninstall`.
- Platform: `uname -s` must be `Darwin` or `Linux`, else `die "unsupported OS: ... (supported: macOS, Linux)"`.
- `write_metadata()`: writes `$ARDUSIM_HOME/.install.json` (flat JSON: `{"home":"...","binDir":"...","ref":"...","repo":"..."}`).
- `json_field() { sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$2" | head -n 1; }` (flat JSON we wrote; no node/jq dependency).
- `do_uninstall()`:
  - `home="$ARDUSIM_HOME"; bin="$ARDUSIM_BIN_DIR"; meta="$home/.install.json"`
  - if metadata exists: `mh="$(json_field home "$meta")"; mb="$(json_field binDir "$meta")"; [ -n "$mh" ] && home="$mh"; [ -n "$mb" ] && bin="$mb"` (metadata is authoritative for a recorded install).
  - `rm -f "$bin/ardusim"`; `rm -rf "$home"`
  - `log "uninstalled ardusim (removed $home and $bin/ardusim)"`
  - exit 0 (idempotent).
- `check_node()`:
  - `have node` and `have npm` or die with clear message.
  - node major: `node_major=$(node -p "process.versions.node.split('.')[0]")`; if < 26 die `"node >= 26 required (found $(node -v))"`.
- `fetch_source()` (install/update):
  - needs `git` OR (`curl` and `tar`). Prefer git.
  - if `"$ARDUSIM_HOME/.git"` exists: `git -C "$ARDUSIM_HOME" fetch --depth 1 origin "$ARDUSIM_REF"`, `git -C "$ARDUSIM_HOME" checkout -f FETCH_HEAD` (or `reset --hard FETCH_HEAD`), then clean? (avoid stale files) use `git -C "$ARDUSIM_HOME" reset --hard FETCH_HEAD`.
  - else if dir exists but not a git repo: remove it and re-clone (or extract).
  - clone path: `git clone --depth 1 --branch "$ARDUSIM_REF" "$ARDUSIM_REPO" "$ARDUSIM_HOME"`. If branch flag fails (ref is a SHA/tag not a branch name), fall back to clone + fetch/checkout.
  - tarball fallback (no git): download `https://codeload.github.com/dogman189/ardusim/tar.gz/refs/heads/$ARDUSIM_REF` (and also try `refs/tags/$ARDUSIM_REF` on failure) to a temp dir, extract, move contents into `$ARDUSIM_HOME`.
  - require that `$ARDUSIM_HOME/package.json` exists after fetch, else die.
- `build_install()`:
  - `(cd "$ARDUSIM_HOME" && npm install && npm run build)`
  - `[ -f "$ARDUSIM_HOME/dist/cli.js" ] || die "build failed: dist/cli.js not found"`
  - `chmod +x "$ARDUSIM_HOME/dist/cli.js"`
  - `mkdir -p "$ARDUSIM_BIN_DIR"`
  - `ln -sfn "$ARDUSIM_HOME/dist/cli.js" "$ARDUSIM_BIN_DIR/ardusim"`
  - `write_metadata`
- `check_avr()`:
  - missing tools = any of `avr-gcc avr-g++ avr-objcopy avr-size` not found.
  - if none missing: `log "avr toolchain: found"`, return 0.
  - print platform-specific instructions:
    - macOS: `brew tap osx-cross/avr && brew install avr-gcc`
    - Linux with apt: `sudo apt-get update && sudo apt-get install -y gcc-avr avr-libc binutils-avr`
    - Linux with dnf: `sudo dnf install -y avr-gcc avr-libc avr-binutils`
    - Linux with pacman: `sudo pacman -S --needed avr-gcc avr-libc avr-binutils`
    - else: generic "install avr-gcc, avr-libc, and avr binutils for your distro"
  - `die "ardusim installed to $ARDUSIM_HOME, but AVR toolchain is missing ($(missing list)). Install it with the command above, then run 'ardusim --help'."`
- Main dispatch:
  - `uninstall` => `do_uninstall`
  - `install|update` => `check_node`; `fetch_source`; `build_install`; print PATH warning if `$ARDUSIM_BIN_DIR` not in PATH; `check_avr`; `log "installed ardusim to $ARDUSIM_HOME (symlink: $ARDUSIM_BIN_DIR/ardusim)"` (note: when avr-gcc missing, check_avr dies after printing instructions — this is intentional per spec).

Make the script `chmod +x`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/install.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add install.sh test/install.test.ts
git commit -m "feat: add install.sh for curl install/update/uninstall"
```


### Task 2: CLI `update` and `uninstall` subcommands

**Files:**
- Modify: `src/cli.ts`
- Modify: `src/usage.ts`
- Test: `test/cli.test.ts`

**Interfaces:**
- Consumes: `install.sh` at package root (`resolve(dirname(fileURLToPath(import.meta.url)), "..", "install.sh")`), same ROOT logic as `src/compile.ts`.
- Produces: `parseArgs(["update"])` => `{ command: "update", chip: "uno", realtime: false, freshEeprom: false }`; `parseArgs(["uninstall"])` similarly. `ardusim update`/`ardusim uninstall` exec the installer and exit with its status.

- [ ] **Step 1: Write the failing tests**

Add to `test/cli.test.ts`:

```ts
test("parseArgs: update command", () => {
  const args = parseArgs(["update"]);
  assert.equal(args.command, "update");
});

test("parseArgs: uninstall command", () => {
  const args = parseArgs(["uninstall"]);
  assert.equal(args.command, "uninstall");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/cli.test.ts`
Expected: FAIL with `unknown command "update"`.

- [ ] **Step 3: Implement CLI changes**

In `src/cli.ts`:

1. Extend `ParsedArgs.command` type to `"run" | "compile" | "help" | "update" | "uninstall"`.
2. In `parseArgs`, accept `update` and `uninstall` as commands (no sketch required):
   - `if (command === "update" || command === "uninstall") { return { command, chip: "uno", realtime: false, freshEeprom: false }; }`
   - keep existing unknown-command check after this.
3. Add imports needed for delegation: `spawnSync` from `node:child_process`, `existsSync` from `node:fs`, `fileURLToPath` from `node:url`, `resolve` from `node:path` (note: `resolve` is already not imported; `join`/`dirname`/`basename` are; add `resolve`).
4. Add:

```ts
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function runInstaller(action: "update" | "uninstall"): never {
  const installer = join(ROOT, "install.sh");
  if (existsSync(installer)) {
    const r = spawnSync("bash", [installer, action], { stdio: "inherit" });
    if (r.error) {
      console.error(`error: failed to run installer: ${r.error.message}`);
      process.exit(1);
    }
    process.exit(r.status ?? 1);
  }

  // Fallback for installs without a bundled installer (should be rare): handle
  // uninstall directly for the default location; update requires the installer.
  const home = process.env.ARDUSIM_HOME ?? join(process.env.HOME ?? "", ".ardusim");
  const bin = process.env.ARDUSIM_BIN_DIR ?? join(process.env.HOME ?? "", ".local", "bin");
  const link = join(bin, "ardusim");

  if (action === "uninstall") {
    let removed = false;
    if (existsSync(link)) { rmSync(link, { force: true }); removed = true; }
    if (existsSync(home)) { rmSync(home, { recursive: true, force: true }); removed = true; }
    console.log(removed ? `uninstalled ardusim (removed ${home} and ${link})` : "ardusim: nothing to uninstall");
    process.exit(0);
  }

  console.error("error: update requires install.sh (re-run the curl installer to update)");
  process.exit(1);
}
```

Add `rmSync` to the `node:fs` import.

5. In `main()`, dispatch before the try/compile block:

```ts
    switch (args.command) {
      case "help":
        printHelp();
        break;
      case "update":
      case "uninstall":
        runInstaller(args.command);
        break;
      case "compile": {
        const { hexPath } = compileSketch(args.sketch!, args.chip);
        console.log(hexPath);
        break;
      }
      case "run":
        await runSketch(args); // ends in flushAndExit(0)
        break;
    }
```

6. Update `printHelp()` to include the new commands:

```
Usage:
  ardusim run <sketch.ino> [options]   compile, then run until --duration or Ctrl-C
  ardusim compile <sketch.ino> [--chip <name>]  compile to Intel HEX and print the path
  ardusim update                       update ardusim to the latest installed ref
  ardusim uninstall                    remove the ardusim install and symlink
  ardusim help | --help | -h           show this help
  ardusim --version | -V               print the version
```

In `src/usage.ts`: no change required (memory-usage formatting only).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm run build && node --test test/cli.test.ts`
Expected: PASS, including the two new tests and all existing cli tests.

- [ ] **Step 5: Commit**

```bash
git add src/cli.ts test/cli.test.ts
git commit -m "feat: add ardusim update and uninstall commands"
```


### Task 3: README install/update/uninstall docs

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Update README**

Replace the "One-time setup" section with an install-first section that keeps manual setup as fallback. The top of README (through Usage) should read:

````md
## Install (Linux & macOS)

Requirements: Node.js >= 26, and the AVR toolchain (`avr-gcc`, `avr-g++`, `avr-objcopy`, `avr-size`).

```sh
curl -fsSL https://raw.githubusercontent.com/dogman189/ardusim/2026-12-31-ardusim/install.sh | bash
```

The installer puts `ardusim` in `~/.local/bin` and the install in `~/.ardusim` (override with `ARDUSIM_BIN_DIR` / `ARDUSIM_HOME`). Re-run it to update, or:

```sh
ardusim update
ardusim uninstall
# or without the CLI on PATH:
curl -fsSL https://raw.githubusercontent.com/dogman189/ardusim/2026-12-31-ardusim/install.sh | bash -s -- update
curl -fsSL https://raw.githubusercontent.com/dogman189/ardusim/2026-12-31-ardusim/install.sh | bash -s -- uninstall
```

If the AVR toolchain is missing, the installer prints the exact command for your platform (Homebrew on macOS; apt/dnf/pacman on Linux) and exits with a clear message.

<details>
<summary>Manual setup (from a clone)</summary>

```sh
# macOS (Homebrew)
brew tap osx-cross/avr
brew trust osx-cross/avr    # Homebrew refuses formulas from untrusted taps
brew install avr-gcc

# Debian/Ubuntu
sudo apt-get install gcc-avr avr-libc binutils-avr

# then, inside the repo
npm install
npm run build               # emits dist/ — tests and the CLI run from there
```

Optional: `npm link` puts an `ardusim` binary on your PATH.
</details>
````

Also update the `Usage` block in README to include:

```
ardusim update                        update to the latest installed ref
ardusim uninstall                     remove the install and symlink
```

And change the opening requirements line "macOS on Apple Silicon, Node.js ≥ 26, Homebrew." in prose is no longer accurate — remove/adjust that phrasing anywhere it appears (the intro stays; the setup section is replaced as above).

- [ ] **Step 2: Verify README renders sensibly (quick sanity read)**

Run: `grep -n "curl -fsSL" README.md` and confirm the install command appears.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: document curl install, update, and uninstall"
```

### Task 4: Full verification

**Files:**
- None (verification only)

- [ ] **Step 1: Syntax check the installer**

Run: `bash -n install.sh`
Expected: exit 0, no output.

- [ ] **Step 2: Build and run full test suite**

Run: `npm test`
Expected: all tests pass (existing + new install/cli tests).

- [ ] **Step 3: Smoke the CLI help**

Run: `node dist/cli.js --help`
Expected: output includes `update` and `uninstall` commands.

- [ ] **Step 4: Smoke uninstall against a temp HOME**

Run:
```bash
TMP=$(mktemp -d)
HOME2="$TMP/home"; BIN2="$TMP/bin"; mkdir -p "$HOME2/.ardusim/dist" "$BIN2"
printf '#!/usr/bin/env node\n' > "$HOME2/.ardusim/dist/cli.js"
ln -s "$HOME2/.ardusim/dist/cli.js" "$BIN2/ardusim"
ARDUSIM_HOME="$HOME2/.ardusim" ARDUSIM_BIN_DIR="$BIN2" bash install.sh uninstall
test ! -e "$HOME2/.ardusim" && test ! -e "$BIN2/ardusim" && echo OK
```
Expected: prints uninstall message and `OK`.

- [ ] **Step 5: Confirm git status is clean except unrelated .DS_Store**

Run: `git status --short`
Expected: only `.DS_Store` (preexisting untracked) or clean.
