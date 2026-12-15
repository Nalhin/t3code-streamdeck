# T3 Code Sessions for Stream Deck

An unofficial Stream Deck plugin for [T3 Code](https://t3.codes). It puts your active threads on the keys and your usage on the dials, so you can see at a glance what is running, what needs you and how much of your limits is left.

Not affiliated with T3 Tools, Anthropic or OpenAI.

![A Stream Deck + showing eight T3 Code threads on the keys and the Summary, Done, Codex usage and Claude usage dials on the touch strip](docs/images/deck.png)

<sub>Rendered by the plugin from sample data.</sub>

## Actions

**Thread** (key). One of your active T3 Code threads, oldest first, so each thread keeps its key until you settle it. The colour shows the state: blue while running (with a timer), amber and blinking when it needs your answer, green when done, red when failed. The Claude or OpenAI mark shows which provider runs it. Press to open the thread.

![Thread keys while running, waiting for you, done, failed, stopped and not started](docs/images/thread-keys.png)

**Summary** (dial). How many threads are running, need you, or are finished and waiting for review. Turn to step through the threads that need you, then the finished ones waiting longest for review; it goes back to the counts after 20 seconds. Press to open the thread shown, or the next one from the counts.

**Done** (dial). What got done over the last 14 days. Turn to switch between threads you settled, pull requests merged from T3 threads and agent turns finished. Press to open T3 Code.

**Claude usage** and **Codex usage** (dials). How much of your 5 hour, weekly or monthly limits is left, with an even pace tick and the time until reset. Turn to see the daily API cost estimate and processed tokens for the last 14 days. Both are off until you press them once, see [Privacy](#privacy).

![Every dial and the pages you reach by turning it](docs/images/dials.png)

Keys work on any Stream Deck. Dials need a Stream Deck +.

## Requirements

- macOS 12 or later
- Stream Deck 7.1 or later
- T3 Code desktop app, tested with 0.1.16

## Install

```sh
curl -fsSL https://github.com/Nalhin/t3code-streamdeck/releases/latest/download/install.sh | bash
```

The script downloads the latest release and opens it in Stream Deck, which asks you to confirm. To pick a version, run it as `curl ... | T3CODE_STREAMDECK_VERSION=0.1.0 bash`. You can also download the `.streamDeckPlugin` file from [Releases](https://github.com/Nalhin/t3code-streamdeck/releases) and double click it.

## Install from source

```sh
npm install
npm run build
npm run link
```

Then restart the Stream Deck app if the actions do not show up. They are in the **T3 Code Sessions** category.

`npm run pack` builds a `.streamDeckPlugin` file in `dist/` that you can double click to install.

## How it works

The plugin reads T3 Code's local state database (`~/.t3/userdata/statev2.sqlite`) read only, once a second. Spending and token charts come from T3 Code's own usage cache and model prices in the same folder. Set `T3CODE_HOME` if your T3 Code data lives elsewhere.

These are T3 Code's internal files, not a public API, so a T3 Code update can break the plugin until it is adapted.

## Privacy

There is no telemetry and nothing is sent anywhere unless you turn on a usage dial.

- **Claude usage**: after you press the dial once, the plugin reads your Claude Code login from the macOS Keychain (macOS asks you to allow this) and sends it only to `api.anthropic.com` to read your usage limits.
- **Codex usage**: after you press the dial once, the plugin reads your Codex login from `~/.codex/auth.json` (or `$CODEX_HOME`) and sends it only to `chatgpt.com` to read your usage limits.

Both endpoints are undocumented and may change or stop working. Logins are never refreshed, stored or logged by the plugin.

## Development

```sh
npm run watch      # rebuild and restart the plugin on every change
npm run typecheck  # check the TypeScript
npm run validate   # check the manifest
npm run preview    # render keys and dials from your own T3 data to preview/index.html
npm run screenshots  # regenerate the README images from sample data (needs Google Chrome)
```

Developer mode has to be on for `streamdeck restart` to work: run `npx streamdeck dev` once.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org) (`feat:`, `fix:`, `docs:`, `refactor:`). On every push to `main`, [release-please](https://github.com/googleapis/release-please) keeps a release pull request open with the next version and changelog. Merging it tags the release, and the release workflow attaches the packed plugin and `install.sh`.

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
