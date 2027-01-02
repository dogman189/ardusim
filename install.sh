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

json_field() {
  # Flat JSON written by this script; no node/jq dependency.
  sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$2" | head -n 1
}

write_metadata() {
  mkdir -p "$ARDUSIM_HOME"
  cat > "$ARDUSIM_HOME/.install.json" <<META
{"home":"$ARDUSIM_HOME","binDir":"$ARDUSIM_BIN_DIR","ref":"$ARDUSIM_REF","repo":"$ARDUSIM_REPO"}
META
}

do_uninstall() {
  local home="$ARDUSIM_HOME"
  local bin="$ARDUSIM_BIN_DIR"
  local meta="$home/.install.json"
  if [ -f "$meta" ]; then
    local mh mb
    mh="$(json_field home "$meta")"
    mb="$(json_field binDir "$meta")"
    [ -n "$mh" ] && home="$mh"
    [ -n "$mb" ] && bin="$mb"
  fi

  local link="$bin/ardusim"
  local removed_link="no"
  if [ -L "$link" ]; then
    local target
    target="$(readlink "$link" 2>/dev/null || true)"
    case "$target" in
      "$home"/*)
        rm -f "$link"
        removed_link="yes"
        ;;
      *)
        log "warning: $link points to $target (not $home); leaving it in place"
        ;;
    esac
  elif [ -e "$link" ]; then
    log "warning: $link exists but is not a symlink; leaving it in place"
  fi

  rm -rf "$home"
  if [ "$removed_link" = "yes" ]; then
    log "uninstalled ardusim (removed $home and $link)"
  else
    log "uninstalled ardusim (removed $home; $link not removed)"
  fi
  exit 0
}

check_node() {
  have node || die "node is required (need node >= 26). Install Node.js, then re-run."
  have npm || die "npm is required. Install Node.js/npm, then re-run."
  local node_major
  node_major="$(node -p "process.versions.node.split('.')[0]")"
  if [ "$node_major" -lt 26 ]; then
    die "node >= 26 required (found $(node -v))"
  fi
}

fetch_source() {
  if [ -d "$ARDUSIM_HOME/.git" ]; then
    have git || die "git is required to update an existing git install"
    log "updating source in $ARDUSIM_HOME ($ARDUSIM_REF)"
    git -C "$ARDUSIM_HOME" fetch --depth 1 origin "$ARDUSIM_REF" 2>/dev/null || git -C "$ARDUSIM_HOME" fetch origin "$ARDUSIM_REF"
    git -C "$ARDUSIM_HOME" reset --hard FETCH_HEAD
    return 0
  fi

  if [ -d "$ARDUSIM_HOME" ] && [ ! -f "$ARDUSIM_HOME/package.json" ]; then
    # Existing dir but not a valid install/source; replace it.
    rm -rf "$ARDUSIM_HOME"
  fi

  if [ -d "$ARDUSIM_HOME" ] && [ -f "$ARDUSIM_HOME/package.json" ] && [ ! -d "$ARDUSIM_HOME/.git" ]; then
    # Tarball-style install: replace with a fresh fetch.
    rm -rf "$ARDUSIM_HOME"
  fi

  mkdir -p "$(dirname "$ARDUSIM_HOME")"

  if have git; then
    log "cloning $ARDUSIM_REPO ($ARDUSIM_REF)"
    if git clone --depth 1 --branch "$ARDUSIM_REF" "$ARDUSIM_REPO" "$ARDUSIM_HOME" 2>/dev/null; then
      :
    else
      rm -rf "$ARDUSIM_HOME"
      git clone "$ARDUSIM_REPO" "$ARDUSIM_HOME"
      git -C "$ARDUSIM_HOME" checkout "$ARDUSIM_REF"
    fi
    return 0
  fi

  have curl || die "git or curl is required to install ardusim"
  have tar || die "tar is required to install ardusim without git"
  local tmp archive extracted repo_path
  repo_path="${ARDUSIM_REPO#https://github.com/}"
  repo_path="${repo_path#git@github.com:}"
  repo_path="${repo_path%.git}"
  if [ -z "$repo_path" ] || [ "$repo_path" = "$ARDUSIM_REPO" ]; then
    die "tarball fallback only supports GitHub repos; install git or use a GitHub ARDUSIM_REPO (got: $ARDUSIM_REPO)"
  fi
  tmp="$(mktemp -d)"
  archive="$tmp/ardusim.tar.gz"
  log "downloading $ARDUSIM_REPO ($ARDUSIM_REF)"
  if ! curl -fsSL "https://codeload.github.com/${repo_path}/tar.gz/refs/heads/$ARDUSIM_REF" -o "$archive"; then
    curl -fsSL "https://codeload.github.com/${repo_path}/tar.gz/refs/tags/$ARDUSIM_REF" -o "$archive" \
      || { rm -rf "$tmp"; die "failed to download ref '$ARDUSIM_REF' from $ARDUSIM_REPO"; }
  fi
  tar -xzf "$archive" -C "$tmp"
  extracted="$(find "$tmp" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  [ -n "$extracted" ] || { rm -rf "$tmp"; die "failed to extract source archive"; }
  rm -rf "$ARDUSIM_HOME"
  mv "$extracted" "$ARDUSIM_HOME"
  rm -rf "$tmp"
}

build_install() {
  [ -f "$ARDUSIM_HOME/package.json" ] || die "source not found at $ARDUSIM_HOME (missing package.json)"
  log "building in $ARDUSIM_HOME"
  (cd "$ARDUSIM_HOME" && npm install && npm run build)
  [ -f "$ARDUSIM_HOME/dist/cli.js" ] || die "build failed: dist/cli.js not found"
  chmod +x "$ARDUSIM_HOME/dist/cli.js"
  mkdir -p "$ARDUSIM_BIN_DIR"
  ln -sfn "$ARDUSIM_HOME/dist/cli.js" "$ARDUSIM_BIN_DIR/ardusim"
  write_metadata
}

check_avr() {
  local missing=()
  local tool
  for tool in avr-gcc avr-g++ avr-objcopy avr-size; do
    have "$tool" || missing+=("$tool")
  done
  if [ "${#missing[@]}" -eq 0 ]; then
    log "avr toolchain: found"
    return 0
  fi

  log "AVR toolchain missing: ${missing[*]}"

  case "$(uname -s)" in
    Darwin)
      if have brew; then
        log "installing AVR toolchain via Homebrew (osx-cross/avr)..."
        brew tap osx-cross/avr
        brew install avr-gcc
      else
        log "Homebrew not found. Install it, then run:"
        log "  brew tap osx-cross/avr"
        log "  brew install avr-gcc"
        die "ardusim installed to $ARDUSIM_HOME, but AVR toolchain is missing (${missing[*]})."
      fi
      ;;
    Linux)
      local SUDO=()
      if [ "$(id -u)" -ne 0 ]; then
        if have sudo; then
          SUDO=(sudo)
        else
          log "sudo is required to install system packages automatically."
          die "ardusim installed to $ARDUSIM_HOME, but AVR toolchain is missing (${missing[*]}). Re-run as root or install avr-gcc/avr-libc manually."
        fi
      fi
      if have apt-get; then
        log "installing AVR toolchain via apt..."
        "${SUDO[@]}" apt-get update
        "${SUDO[@]}" apt-get install -y gcc-avr avr-libc binutils-avr
      elif have dnf; then
        log "installing AVR toolchain via dnf..."
        "${SUDO[@]}" dnf install -y avr-gcc avr-libc avr-binutils
      elif have pacman; then
        log "installing AVR toolchain via pacman..."
        # -Sy refreshes package DB; avoid -Syu (full upgrade) in an automated installer.
        "${SUDO[@]}" pacman -Sy --needed --noconfirm avr-gcc avr-libc avr-binutils
      else
        log "no supported package manager found (need apt-get, dnf, or pacman)."
        log "install avr-gcc, avr-libc, and avr-binutils for your distro, then re-run."
        die "ardusim installed to $ARDUSIM_HOME, but AVR toolchain is missing (${missing[*]})."
      fi
      ;;
  esac

  missing=()
  for tool in avr-gcc avr-g++ avr-objcopy avr-size; do
    have "$tool" || missing+=("$tool")
  done
  if [ "${#missing[@]}" -eq 0 ]; then
    log "avr toolchain: installed"
    return 0
  fi

  die "ardusim installed to $ARDUSIM_HOME, but AVR toolchain install did not provide: ${missing[*]}"
}

check_arm() {
  local missing=()
  local tool
  for tool in arm-none-eabi-gcc arm-none-eabi-g++ arm-none-eabi-objcopy arm-none-eabi-size; do
    have "$tool" || missing+=("$tool")
  done
  if [ "${#missing[@]}" -eq 0 ]; then
    log "arm toolchain: found"
    return 0
  fi

  log "ARM GNU toolchain missing (needed for --chip uno-r4): ${missing[*]}"

  case "$(uname -s)" in
    Darwin)
      if have brew; then
        log "installing ARM GNU toolchain via Homebrew..."
        if ! brew install --cask gcc-arm-embedded; then
          log "warning: automatic ARM toolchain install failed."
          log "Install it manually, then re-run:"
          log "  brew install --cask gcc-arm-embedded"
          return 0
        fi
      else
        log "Homebrew not found. Install the ARM GNU toolchain manually, then re-run:"
        log "  brew install --cask gcc-arm-embedded"
        return 0
      fi
      ;;
    Linux)
      local SUDO=()
      if [ "$(id -u)" -ne 0 ]; then
        if have sudo; then
          SUDO=(sudo)
        else
          log "warning: sudo is required to install system packages automatically."
          log "Install the ARM GNU toolchain manually (gcc-arm-none-eabi / binutils-arm-none-eabi)."
          return 0
        fi
      fi
      if have apt-get; then
        log "installing ARM GNU toolchain via apt..."
        # libnewlib-arm-none-eabi provides the C runtime; libstdc++-arm-none-eabi-newlib
        # provides C++ headers/libs needed by the Arduino Renesas core.
        if ! { "${SUDO[@]}" apt-get update && "${SUDO[@]}" apt-get install -y gcc-arm-none-eabi g++-arm-none-eabi binutils-arm-none-eabi libnewlib-arm-none-eabi libstdc++-arm-none-eabi-newlib; }; then
          log "warning: automatic ARM toolchain install failed (full package set). Retrying with minimal packages..."
          if ! "${SUDO[@]}" apt-get install -y gcc-arm-none-eabi binutils-arm-none-eabi libnewlib-arm-none-eabi; then
            log "warning: automatic ARM toolchain install failed."
            log "Install it manually: sudo apt-get install gcc-arm-none-eabi g++-arm-none-eabi binutils-arm-none-eabi libnewlib-arm-none-eabi libstdc++-arm-none-eabi-newlib"
            return 0
          fi
        fi
      elif have dnf; then
        log "installing ARM GNU toolchain via dnf..."
        # gcc-cs-c++ provides arm-none-eabi-g++; newlib provides the C/C++ runtime.
        if ! "${SUDO[@]}" dnf install -y arm-none-eabi-gcc-cs arm-none-eabi-gcc-cs-c++ arm-none-eabi-binutils-cs arm-none-eabi-newlib; then
          log "warning: automatic ARM toolchain install failed."
          log "Install it manually: sudo dnf install arm-none-eabi-gcc-cs arm-none-eabi-gcc-cs-c++ arm-none-eabi-binutils-cs arm-none-eabi-newlib"
          return 0
        fi
      elif have pacman; then
        log "installing ARM GNU toolchain via pacman..."
        # -Sy refreshes package DB; avoid -Syu (full upgrade) in an automated installer.
        if "${SUDO[@]}" pacman -Sy --needed --noconfirm arm-none-eabi-gcc arm-none-eabi-binutils arm-none-eabi-newlib; then
          :
        else
          # Packages may be unavailable in enabled repos (or require AUR on some setups).
          local aur_helper=""
          if have yay; then
            aur_helper="yay"
          elif have paru; then
            aur_helper="paru"
          fi
          if [ -n "$aur_helper" ]; then
            log "pacman install failed; trying $aur_helper..."
            if ! "$aur_helper" -S --needed --noconfirm arm-none-eabi-gcc arm-none-eabi-binutils arm-none-eabi-newlib; then
              log "warning: automatic ARM toolchain install failed."
              log "Install manually: $aur_helper -S arm-none-eabi-gcc arm-none-eabi-binutils arm-none-eabi-newlib"
              return 0
            fi
          else
            log "warning: automatic ARM toolchain install failed (packages not found in pacman repos)."
            log "On Arch, these are in the 'extra' repo or AUR. Enable 'extra' in /etc/pacman.conf, or install via an AUR helper:"
            log "  sudo pacman -Sy --needed arm-none-eabi-gcc arm-none-eabi-binutils arm-none-eabi-newlib"
            log "  # or: yay -S arm-none-eabi-gcc arm-none-eabi-binutils arm-none-eabi-newlib"
            return 0
          fi
        fi
      else
        log "no supported package manager found (need apt-get, dnf, or pacman)."
        log "Install arm-none-eabi-gcc/g++/objcopy/size manually for --chip uno-r4 support."
        return 0
      fi
      ;;
  esac

  missing=()
  for tool in arm-none-eabi-gcc arm-none-eabi-g++ arm-none-eabi-objcopy arm-none-eabi-size; do
    have "$tool" || missing+=("$tool")
  done
  if [ "${#missing[@]}" -eq 0 ]; then
    log "arm toolchain: installed"
  else
    log "warning: ARM toolchain install did not provide: ${missing[*]}"
    log "Install arm-none-eabi-gcc/g++/objcopy/size manually for --chip uno-r4 support."
  fi
}

check_qemu_uno_r4() {
  local version="${ARDUSIM_QEMU_UNOR4_VERSION:-v11.1.1-unor4.6}"
  local tools_dir="$ARDUSIM_HOME/tools/qemu-arduino-uno-r4"
  local install_dir="$tools_dir/$version"
  local current_bin="$tools_dir/current/bin/qemu-system-arm"

  # Already installed and working?
  if [ -x "$current_bin" ]; then
    local out
    out="$("$current_bin" -M help 2>/dev/null || true)"
    if printf '%s' "$out" | grep -q "arduino-uno-r4"; then
      log "qemu arduino-uno-r4: found ($version)"
      return 0
    fi
  fi
  # Also accept a system/PATH qemu that already supports the machine.
  if have qemu-system-arm; then
    local out
    out="$(qemu-system-arm -M help 2>/dev/null || true)"
    if printf '%s' "$out" | grep -q "arduino-uno-r4"; then
      log "qemu arduino-uno-r4: found on PATH"
      return 0
    fi
  fi

  local os arch asset
  case "$(uname -s)" in
    Darwin) os="macos" ;;
    Linux) os="linux" ;;
    *)
      log "warning: no prebuilt qemu-arduino-uno-r4 for $(uname -s); install manually: https://github.com/iory/qemu-arduino-uno-r4"
      return 0
      ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) arch="arm64" ;;
    x86_64|amd64) arch="x86_64" ;;
    *)
      log "warning: no prebuilt qemu-arduino-uno-r4 for arch $(uname -m); install manually: https://github.com/iory/qemu-arduino-uno-r4"
      return 0
      ;;
  esac
  # v11.1.1-unor4.6 has no macos-x86_64 asset; fall back to previous release.
  if [ "$os" = "macos" ] && [ "$arch" = "x86_64" ]; then
    version="v11.1.1-unor4.5"
    install_dir="$tools_dir/$version"
  fi
  asset="qemu-arduino-uno-r4-${version}-${os}-${arch}.tar.gz"
  local url="https://github.com/iory/qemu-arduino-uno-r4/releases/download/${version}/${asset}"

  if [ -x "$install_dir/bin/qemu-system-arm" ]; then
    mkdir -p "$tools_dir"
    ln -sfn "$install_dir" "$tools_dir/current"
    log "qemu arduino-uno-r4: found ($version)"
    return 0
  fi

  have curl || { log "warning: curl required to download qemu-arduino-uno-r4; install manually: $url"; return 0; }
  have tar || { log "warning: tar required to extract qemu-arduino-uno-r4; install manually: $url"; return 0; }

  log "installing qemu-arduino-uno-r4 ($version, $os/$arch)..."
  local tmp archive extracted
  tmp="$(mktemp -d)"
  archive="$tmp/$asset"
  if ! curl -fsSL "$url" -o "$archive"; then
    rm -rf "$tmp"
    log "warning: failed to download qemu-arduino-uno-r4 from $url"
    log "Install manually: https://github.com/iory/qemu-arduino-uno-r4"
    return 0
  fi
  if ! tar -xzf "$archive" -C "$tmp"; then
    rm -rf "$tmp"
    log "warning: failed to extract $asset"
    return 0
  fi
  extracted="$(find "$tmp" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  if [ -z "$extracted" ] || [ ! -x "$extracted/bin/qemu-system-arm" ]; then
    rm -rf "$tmp"
    log "warning: qemu-arduino-uno-r4 archive did not contain bin/qemu-system-arm"
    return 0
  fi

  mkdir -p "$tools_dir"
  rm -rf "$install_dir"
  mv "$extracted" "$install_dir"
  ln -sfn "$install_dir" "$tools_dir/current"
  rm -rf "$tmp"

  if "$install_dir/bin/qemu-system-arm" -M help 2>/dev/null | grep -q "arduino-uno-r4"; then
    log "qemu arduino-uno-r4: installed ($version)"
  else
    log "warning: downloaded qemu-system-arm does not advertise arduino-uno-r4 machine"
  fi
}

main() {
  local action="${1:-install}"
  case "$action" in
    --help|-h|help)
      usage
      exit 0
      ;;
    install|update|uninstall)
      ;;
    *)
      usage >&2
      die "unknown action: $action"
      ;;
  esac

  case "$(uname -s)" in
    Darwin|Linux) ;;
    *)
      die "unsupported OS: $(uname -s) (supported: macOS, Linux)"
      ;;
  esac

  if [ "$action" = "uninstall" ]; then
    do_uninstall
  fi

  check_node
  fetch_source
  build_install

  case ":$PATH:" in
    *":$ARDUSIM_BIN_DIR:"*) ;;
    *) log "note: $ARDUSIM_BIN_DIR is not on PATH; add it to use 'ardusim' directly." ;;
  esac

  check_avr
  check_arm
  check_qemu_uno_r4
  log "installed ardusim to $ARDUSIM_HOME (symlink: $ARDUSIM_BIN_DIR/ardusim)"
}

main "$@"
