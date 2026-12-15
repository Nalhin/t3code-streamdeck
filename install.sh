#!/usr/bin/env bash
set -euo pipefail

repo="Nalhin/t3code-streamdeck"
asset="io.github.nalhin.t3code-streamdeck.streamDeckPlugin"
version="${T3CODE_STREAMDECK_VERSION:-latest}"
app="/Applications/Elgato Stream Deck.app"

fail() {
	echo "$1" >&2
	exit 1
}

[[ "$(uname -s)" == "Darwin" ]] || fail "T3 Code Sessions only runs on macOS."
[[ -d "$app" ]] || fail "Stream Deck is not installed. Get it from https://www.elgato.com/downloads"

installed="$(defaults read "$app/Contents/Info" CFBundleShortVersionString 2>/dev/null || echo 0)"
IFS=. read -r major minor _ <<<"$installed"
major="${major:-0}"
minor="${minor:-0}"
((major > 7 || (major == 7 && minor >= 1))) || fail "Stream Deck $installed is too old. T3 Code Sessions needs 7.1 or newer."

if [[ "$version" == "latest" ]]; then
	url="https://github.com/$repo/releases/latest/download/$asset"
else
	url="https://github.com/$repo/releases/download/v${version#v}/$asset"
fi

file="$(mktemp -d)/$asset"
echo "Downloading $url"
curl -fL --progress-bar -o "$file" "$url" || fail "Download failed. Releases are listed at https://github.com/$repo/releases"
open -a "$app" "$file"
echo "Stream Deck will ask you to install T3 Code Sessions."
