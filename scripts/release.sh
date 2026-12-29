#!/bin/sh
# Builds a universal (Apple Silicon + Intel), ad-hoc signed Piccolo.app and publishes it as a
# GitHub release tagged with the version in src-tauri/tauri.conf.json. install.sh downloads the
# latest release's Piccolo.zip; the app updates itself from its latest.json and Piccolo.app.tar.gz.
#
# Needs: rustup targets aarch64-apple-darwin and x86_64-apple-darwin, `gh` logged in, a
# "## <version> — <date>" section in CHANGELOG.md, and the updater's signing key at
# ~/.tauri/piccolo.key (its public half is in tauri.conf.json; installed apps only accept updates
# signed with it). It asks for the key's passphrase (scripts/signing-key-passphrase.sh sets it),
# unless TAURI_SIGNING_PRIVATE_KEY_PASSWORD has it.
set -eu
cd "$(dirname "$0")/.."

version="$(node -p 'require("./src-tauri/tauri.conf.json").version')"
tag="v$version"
key="$HOME/.tauri/piccolo.key"
# Only this key signs Piccolo. A key exported for another app (e.g. in ~/.zshrc) would make the
# signer refuse -f below and could end up signing the build.
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PATH

if [ -n "$(git status --porcelain)" ]; then
  echo "Commit your changes first: the release is tagged at HEAD." >&2
  exit 1
fi
if gh release view "$tag" >/dev/null 2>&1; then
  echo "Release $tag exists already: bump the version in src-tauri/tauri.conf.json." >&2
  exit 1
fi
if ! grep -q "^## $version " CHANGELOG.md; then
  echo "Describe $version in CHANGELOG.md first (a \"## $version — <date>\" section)." >&2
  exit 1
fi
if [ ! -f "$key" ]; then
  echo "The updater's signing key $key is missing." >&2
  exit 1
fi

# Older pnpm ignores minimumReleaseAge in pnpm-workspace.yaml.
case "$(pnpm --version)" in
  10.1[6-9].* | 10.[2-9][0-9].* | 1[1-9].*) ;;
  *)
    echo "pnpm $(pnpm --version) is too old: the release needs 10.16 or later (package.json's packageManager)." >&2
    exit 1
    ;;
esac

if [ -z "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD+set}" ]; then
  if [ ! -t 0 ]; then
    echo "Run this in a terminal: it asks for the signing key's passphrase." >&2
    exit 1
  fi
  printf "Passphrase for %s: " "$key"
  trap 'stty echo' EXIT INT TERM
  stty -echo
  read -r TAURI_SIGNING_PRIVATE_KEY_PASSWORD
  stty echo
  echo
fi
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD
# A wrong passphrase or key fails now, not after the build or, worse, in the installed apps.
check="$(mktemp -d)"
echo "passphrase check" > "$check/file"
if ! out="$(pnpm tauri signer sign -f "$key" "$check/file" 2>&1)"; then
  rm -rf "$check"
  if printf '%s' "$out" | grep -q "Wrong password"; then
    echo "That passphrase doesn't open $key." >&2
  else
    printf 'Signing a test file with %s failed:\n%s\n' "$key" "$out" >&2
  fi
  exit 1
fi
# A signature and a public key both name their key in bytes 2 to 10 of their second line.
if ! node -e '
  const id = (text) => Buffer.from(Buffer.from(text, "base64").toString().split("\n")[1] ?? "", "base64").subarray(2, 10).toString("hex");
  const own = id(require("./src-tauri/tauri.conf.json").plugins.updater.pubkey);
  process.exit(own && own === id(require("fs").readFileSync(process.argv[1], "utf8")) ? 0 : 1);
' "$check/file.sig"; then
  rm -rf "$check"
  echo "$key doesn't belong to the public key in src-tauri/tauri.conf.json: installed apps would refuse the update." >&2
  exit 1
fi
rm -rf "$check"

# Build exactly the locked dependencies: a release must not pick up a newly published version.
pnpm install --frozen-lockfile

# The build reads the key from its path (`signer sign` above takes it only as -f).
export TAURI_SIGNING_PRIVATE_KEY="$key"
pnpm tauri build --target universal-apple-darwin --bundles app \
  --config '{"bundle":{"createUpdaterArtifacts":true}}' -- --locked

bundle="src-tauri/target/universal-apple-darwin/release/bundle"
app="$bundle/macos/Piccolo.app"
codesign --verify --strict "$app"
zip="$bundle/Piccolo.zip"
rm -f "$zip"
ditto -c -k --keepParent "$app" "$zip"
tarball="$bundle/macos/Piccolo.app.tar.gz"
node scripts/release-files.mjs "$version" "$tarball" "$bundle"

git push origin HEAD

# gh drafts the release, uploads the files and only then publishes it; when an upload fails it
# deletes the draft. So a dropped connection leaves nothing behind, and the upload can simply
# start over, without building and signing again.
tries=3
try=1
until gh release create "$tag" "$zip" "$tarball" "$bundle/latest.json" \
  --title "Piccolo $version" --notes-file "$bundle/notes.md" --target "$(git rev-parse HEAD)"; do
  # Published after all (the connection dropped after GitHub had it): nothing left to do.
  if gh release view "$tag" >/dev/null 2>&1; then
    break
  fi
  if [ "$try" -ge "$tries" ]; then
    echo "Uploading the release failed $tries times. The build is still in $bundle: run this script's last gh release create command by hand to publish it." >&2
    exit 1
  fi
  try=$((try + 1))
  echo "Uploading the release failed. Trying again in 10 seconds ($try of $tries)…" >&2
  sleep 10
done
