#!/usr/bin/env bash
# Keep all installation work in main so an interrupted download cannot run a partial installer.
set -euo pipefail

# Pin the unscoped npm archives from the published release's SHA256SUMS.
version=1.1.1
cli_sha=e04f96f04594a3a1fd97e3308349b6c763203b9e7a4963dd26ecdd9136c18c33
mcp_sha=e21da028d540c6e9eb3ee3c7a0bbe87f9482d8271e093e6e8b2888b901e919ff
node_version=24.24.0

die() {
  printf 'Turnweave installer: %s\n' "$*" >&2
  exit 1
}

fetch_archive() {
  curl -qfsL --proto '=https' --proto-redir '=https' --connect-timeout 15 \
    --max-time 300 --retry 2 --output "$2" "$1"
}

download() {
  local url=$1 file=$2 expected=$3 fallback=${4:-} digest
  # GitHub carries the same signed-off package bytes while npm mirrors catch up.
  # A checksum failure always stops installation, even if another copy exists.
  if ! fetch_archive "$url" "$file"; then
    [[ -n $fallback ]] || die "Could not download $url"
    printf 'Using the Turnweave release archive from GitHub.\n'
    url=$fallback
    fetch_archive "$url" "$file" || die "Could not download $url"
  fi
  if command -v sha256sum >/dev/null; then
    digest=$(sha256sum < "$file")
  else
    digest=$(shasum -a 256 < "$file")
  fi
  [[ ${digest%% *} == "$expected" ]] || die "SHA-256 mismatch for $url"
}

prepare_node() {
  local platform digest archive
  if command -v node >/dev/null && command -v npm >/dev/null &&
     node -e 'const [major, minor] = process.versions.node.split(".").map(Number);
       const cli = major > 18 || (major === 18 && minor >= 18);
       if (!cli || (process.argv[1] === "1" && major < 20)) process.exit(1)' "$mcp" &&
     npm --version >/dev/null 2>&1; then
    ln -s "$(node -p 'process.execPath')" "$stage/node"
    return
  fi

  # Digests come from nodejs.org/dist/v$node_version/SHASUMS256.txt.
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) platform=linux-x64; digest=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
    Linux-aarch64|Linux-arm64) platform=linux-arm64; digest=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 ;;
    Darwin-x86_64) platform=darwin-x64; digest=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
    Darwin-arm64) platform=darwin-arm64; digest=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
    *) die "Please install Node.js 20+ with npm on this platform, then retry." ;;
  esac
  command -v tar >/dev/null || die "Install tar or provide Node.js 20+ and npm."
  printf 'Downloading private Node.js %s for %s...\n' "$node_version" "$platform"
  archive="node-v$node_version-$platform"
  download "https://nodejs.org/dist/v$node_version/$archive.tar.gz" "$work/node.tar.gz" "$digest"
  tar -xzf "$work/node.tar.gz" -C "$work"
  export PATH="$work/$archive/bin:$PATH"
  "$work/$archive/bin/node" --version >/dev/null || die "This runtime is incompatible. Install Node.js 20+ and npm, then retry."
  cp "$work/$archive/bin/node" "$stage/node"
  cp "$work/$archive/LICENSE" "$stage/NODE_LICENSE"
}

cleanup() {
  # Keep the previous installation recoverable even if the final rename failed.
  if [[ -d $work/previous && ! -e $app ]]; then
    mv "$work/previous" "$app" || return
  fi
  if [[ -n ${new_link:-} && ! -e $app/run && $(readlink "$new_link") == "$app/run" ]]; then
    unlink "$new_link"
  fi
  rm -r -- "$work"
}

main() {
  local prefix=${HOME:-}/.local registry=https://registry.npmjs.org
  local release="https://github.com/huang-ml/turnweave/releases/download/v$version"
  local packages executable
  new_link=
  mcp=0
  while (( $# )); do
    case "$1" in
      --with-mcp) mcp=1 ;;
      --prefix) [[ $# -ge 2 && $2 == /* ]] || die "--prefix requires an absolute directory."
        prefix=$2; shift ;;
      -h|--help)
        printf '%s\n' "Install Turnweave $version on macOS or Linux." \
          'Usage: bash install.sh [--with-mcp] [--prefix /absolute/path]' \
          'The default prefix is ~/.local. Missing Node.js and npm are supplied privately.'
        return ;;
      *) die "Unknown option $1. Run with --help for usage." ;;
    esac
    shift
  done
  [[ ${HOME:-} == /* && $prefix == /* && $prefix != *:* ]] || die "Set an absolute HOME and a prefix without colons."
  command -v curl >/dev/null || die "Install curl first."
  command -v sha256sum >/dev/null || command -v shasum >/dev/null || die "Install sha256sum or shasum first."

  unset CDPATH
  mkdir -p "$prefix/bin" "$prefix/lib" || die "Choose a writable directory with --prefix."
  prefix=$(cd -P "$prefix" && pwd)
  app="$prefix/lib/turnweave"
  executable="$prefix/bin/turnweave"
  work="$prefix/lib/.turnweave-install"
  # The private staging directory also excludes concurrent installs to this prefix.
  mkdir -m 700 "$work" || die "Check permissions or an unfinished install at $work."
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM
  if [[ -e $executable || -L $executable ]]; then
    [[ -L $executable && $(readlink "$executable") == "$app/run" ]] || die "Refusing to replace $executable. Choose another --prefix."
  fi
  if [[ -e $app || -L $app ]]; then
    [[ ! -L $app && -f $app/.turnweave-install && ! -L $app/.turnweave-install ]] ||
      die "Refusing to replace $app. Choose another --prefix."
    if [[ -d $app/node_modules/turnweave-mcp ]]; then mcp=1; fi
  fi

  stage="$work/new"
  mkdir -m 700 "$stage"
  cd "$stage"
  unset TURNWEAVE_ADAPTERS TURNWEAVE_MCP_MODULE
  prepare_node
  printf 'Installing Turnweave %s...\n' "$version"
  download "$registry/turnweave/-/turnweave-$version.tgz" "$work/cli.tgz" "$cli_sha" "$release/turnweave-$version.tgz"
  packages=("$work/cli.tgz")
  if (( mcp )); then
    download "$registry/turnweave-mcp/-/turnweave-mcp-$version.tgz" "$work/mcp.tgz" "$mcp_sha" "$release/turnweave-mcp-$version.tgz"
    packages+=("$work/mcp.tgz")
  fi
  printf '{"private":true}\n' > package.json
  npm install --prefix "$stage" --no-save --no-package-lock --ignore-scripts --engine-strict \
    --omit=dev --include=optional --no-audit --no-fund --no-update-notifier "${packages[@]}"
  [[ $(./node node_modules/turnweave/bin/turnweave.mjs --version) == "$version" ]] || die "CLI verification failed."
  ./node -e 'require("node:module").createRequire(require.resolve("turnweave/package.json"))("koffi")'
  if (( mcp )); then
    ./node --input-type=module -e 'import {runMcp} from "turnweave-mcp"; if (typeof runMcp !== "function") process.exit(1)'
  fi
  printf '#!/usr/bin/env bash\nexec %q %q "$@"\n' "$app/node" "$app/node_modules/turnweave/bin/turnweave.mjs" > run
  chmod 755 run
  printf '%s\n' "$version" > .turnweave-install

  cd "$prefix"
  if [[ ! -L $executable ]]; then
    ln -s "$app/run" "$executable" || die "Cannot create $executable. Choose a writable --prefix."
    new_link=$executable
  fi
  if [[ -d $app ]]; then mv "$app" "$work/previous"; fi
  mv "$stage" "$app"
  printf 'Installed Turnweave %s at %s\n' "$version" "$executable"
  if (( mcp )); then printf 'MCP companion installed.\n'; fi
  if [[ $(command -v turnweave || true) != "$executable" ]]; then
    printf "Add the installation directory to PATH in your shell:\n  export PATH=%q:\"\$PATH\"\n" "$prefix/bin"
  fi
  printf 'Run turnweave doctor from your project directory.\n'
}

main "$@" </dev/null
