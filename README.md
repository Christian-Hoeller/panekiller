<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/panekiller-dark.svg">
    <img alt="panekiller" src="assets/panekiller-light.svg" width="420">
  </picture>
</h1>

<p align="center">
  <a href="https://github.com/Christian-Hoeller/panekiller/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Christian-Hoeller/panekiller/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/Christian-Hoeller/panekiller/releases/latest"><img alt="release" src="https://img.shields.io/github/v/release/Christian-Hoeller/panekiller"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/github/license/Christian-Hoeller/panekiller"></a>
</p>

> Human open tmux. Human split pane. Human cd. Human type bun run dev. Again. Every project. Pain.
>
> Human type `pk`. Pain gone.

![pk opening a project: three panes boot, then the editor](assets/demo-hero.gif)

## What it does

Every project starts the same way: `cd` in, open a tmux session, split panes, `cd` into sub-dirs, start each dev server, open the editor in a second window. `pk` does all of that from one JSON config: `pk clipboard` and the session is there, servers running, `nvim` waiting. It can also start the project's docker containers, stopping whatever else holds their ports (every project's postgres on `5432`? only the one you're working on runs). Run plain `pk` inside a project and it figures out which one you mean.

## Install

```sh
npm i -g panekiller
```

Latest `main` instead: `npm i -g github:Christian-Hoeller/panekiller`. Uninstall: `npm rm -g panekiller`.

Requirements: **tmux ≥ 3.2**, **Node ≥ 20**, **zsh** (other shells work for the panes, completion is zsh only). macOS and Linux/WSL.

```sh
tmux -V        # tmux 3.2 or newer
node -v        # v20 or newer
pk --version
```

Optional, for muscle memory: `alias tmn=pk`.

## Quick start

Inside a project:

```sh
pk add   # pick the scripts that should get a pane (and docker containers to start)
pk       # open it
```

Change the panes later with `pk edit`. Or by hand: `pk config` and add

```jsonc
"projects": {
  "shop": {
    "root": "~/projects/shop",
    "layouts": { "panes": ["bun run dev:api", "bun run dev:web"] }
  }
}
```

then `pk shop` from anywhere, or `pk` inside `~/projects/shop`.

## Config

Location: `$PK_CONFIG`, else `${XDG_CONFIG_HOME:-~/.config}/panekiller/config.json`. Created with a commented starter on first run. Read fresh on every call, so edits apply immediately (tab completion included). JSONC: comments and trailing commas are fine.

```jsonc
{
  "$schema": "./schema.json",            // written next to the config: autocomplete + validation in your editor

  "settings": {
    "layout": {
      "maxColumns": 2,                   // never more panes side by side
      "extraPane": "left"                // odd counts: which column gets the extra pane
    },
    "editor": { "enabled": true, "windowName": "editor", "cmd": "nvim ." },
    "appsWindowName": "apps",
    "focus": "editor",                   // window focused after creation: "apps" | "editor"
    "paneTitles": false,                 // pane names as titles (pane-border-status top)
    "sendDelayMs": 0                     // wait before typing commands, see Troubleshooting
  },

  "projects": {
    // one layout: a single object
    "blog": {
      "root": "~/projects/blog",
      "layouts": { "panes": ["bun run dev"] }
    },

    // several layouts: an array with ids + "default"
    "clipboard": {
      "root": "~/projects/clipboard",
      "env": { "FORCE_COLOR": "1" },     // every pane + the editor
      "default": "dev",
      "layouts": [
        { "id": "dev", "panes": [
          { "name": "desktop", "cmd": "bun run dev:desktop" },
          { "name": "web", "cmd": "bun run dev", "cwd": "apps/frontend", "env": { "PORT": "3000" } }
        ]},
        { "id": "web", "editor": { "enabled": false }, "panes": ["bun run dev:web"] },
        { "id": "shell", "panes": [{}] } // an empty pane is just a shell
      ]
    }
  }
}
```

| Project field | Type | Notes |
|---|---|---|
| `root` | string | required. Absolute, `~`, or relative to the config file. Must exist |
| `env` | `{ [key]: string }` | applied to every pane and the editor |
| `editor` | partial `settings.editor` | merged over the global editor settings |
| `containers` | string[] | docker container names started on open, see [Docker containers](#docker-containers) |
| `layouts` | layout or layout[] | required |
| `default` | layout id | required with an array, not allowed with a single object |

| Layout field | Type | Notes |
|---|---|---|
| `id` | string | required in arrays, `^[a-z0-9][a-z0-9-_]*$`, unique |
| `panes` | pane[] | required, at least one |
| `root`, `env`, `editor`, `containers` | | override the project's values for this layout |

| Pane field | Type | Notes |
|---|---|---|
| (string) | | shorthand for `{ "cmd": "…" }` in `root` |
| `cmd` | string | typed into the pane's shell and run; omit for a plain shell |
| `cwd` | string | relative to `root`, absolute or `~` |
| `name` | string | pane title when `paneTitles` is on |
| `env` | `{ [key]: string }` | merged over project/layout env |

Merge order: `settings` ← project ← layout ← pane. Objects merge, arrays replace. Project ids can't be `ls`, `config`, `edit`, `kill`, `add`, `switch`, `up`, `completions` or `help` (`up`, `switch` and `config` are new: rename a project called that before upgrading).

Errors point at the spot: `projects.clipboard.layouts[1].id: required when layouts is an array`.

**Editor autocomplete:** the config references `./schema.json`, which `pk` keeps up to date next to it. Neovim's `jsonls`, VS Code and friends pick it up offline.

## Project file (`.panekiller`)

A repo can ship its own layout so people get a working `pk` without touching their config. Put a `.panekiller` file in the project root:

```jsonc
// .panekiller (JSONC, same fields as a project in the config)
{
  "default": "dev",
  "layouts": [
    { "id": "dev", "panes": ["bun run dev", { "cmd": "bun run dev", "cwd": "apps/web" }] },
    { "id": "api", "panes": [{ "cmd": "bun run dev", "cwd": "apps/api" }] }
  ]
}
```

Run plain `pk` anywhere inside the project: the nearest `.panekiller` in `$PWD` or a parent wins over the config, even if a config project also contains that directory. Nothing is written to your config (not even the starter file); your `settings` still apply when you have one. `pk kill` without a name uses it too, and `pk edit` changes the file's panes instead of your config.

| Field | Notes |
|---|---|
| `id` | optional. Session name, defaults to the directory name (lowercased, other characters become `-`). `pk <id>` from inside the project also picks the file |
| `root` | optional. Defaults to the file's directory; relative paths resolve against it |
| `layouts`, `default`, `env`, `editor`, `containers` | as for config projects |

## Layouts

Panes are laid out automatically from their count. Geometry is global (`settings.layout`), never per project. With `maxColumns: 2, extraPane: "left"`:

```
N=1  ┌──────────┐   N=2  ┌────┬────┐   N=3  ┌────┬────┐   N=4  ┌────┬────┐   N=5  ┌────┬────┐
     │    1     │        │ 1  │ 2  │        │ 1  │    │        │ 1  │ 3  │        │ 1  │ 4  │
     │          │        │    │    │        ├────┤ 3  │        ├────┼────┤        ├────┤    │
     │          │        │    │    │        │ 2  │    │        │ 2  │ 4  │        │ 2  ├────┤
     └──────────┘        └────┴────┘        └────┴────┘        └────┴────┘        ├────┤ 5  │
                                                                                  │ 3  │    │
                                                                                  └────┴────┘
```

Columns fill top to bottom, left to right. Equal widths, equal heights.

A project can have several layouts for different tasks: `pk shop be` for the backend, `pk shop fe` for the frontend, `pk shop all` for everything. One session per project, whatever the layout.

![sub-layouts: one pane, one pane, four panes](assets/demo-layouts.gif)

Each pane runs your normal interactive shell; `pk` types the command into it. The command lands in your history, and when it exits or crashes the pane stays at a prompt: ↑ + Enter restarts it.

## Commands

| Command | |
|---|---|
| `pk` | open the project for `$PWD`: the nearest [`.panekiller`](#project-file-panekiller) file, else the config project whose root contains it (deepest match) |
| `pk <project> [layout]` | open a project with its default or the given layout |
| `pk ls` | projects, layouts (`*` = default) and running sessions |
| `pk config` | open the config in `$EDITOR` (fallback `nvim`), validate when it closes |
| `pk add` | add `$PWD` as a project, picking scripts from `package.json` and workspaces (`dev*` preselected) and docker containers |
| `pk edit [project]` | the `pk add` dialog for an existing project (default: project of `$PWD`), current panes and containers preselected; only panes and containers change, the rest of the entry stays |
| `pk kill [project]` | kill the project's session (default: project of `$PWD`) |
| `pk switch [name]` | pick a running tmux session or a configured project and jump to it |
| `pk up [project]` | start the project's [containers](#docker-containers) again (default: the pk session you're in, else project of `$PWD`) |
| `pk completions zsh` | print the zsh completion script |

| Flag | |
|---|---|
| `--fresh` | kill an existing session and rebuild it |
| `--attach` | attach to an existing session without asking |
| `-d`, `--detached` | create the session, don't attach (scripts, CI) |
| `--no-containers` | don't start the project's docker containers |
| `--dry-run` | print the tmux and docker commands instead of running them |
| `-h`, `--help` / `-v`, `--version` | |

Inside tmux, `pk` switches the client to the session instead of nesting.

Exit codes: `0` ok, `1` user error (unknown id, invalid config, missing path), `2` tmux missing or failing.

![pk ls and pk kill](assets/demo-ls.gif)

## Switching sessions

`pk switch` lists every running tmux session (pk or not) first, then the configured projects that aren't running. Type to filter, Enter to jump. Sessions are ordered by last use, so Enter alone takes you back to the previous one.

```sh
pk switch            # picker
pk switch scratch    # straight to a running session, or build and enter a project
```

A name matches a running session first, then a project id. Projects that aren't running are built with their default layout. Inside tmux it switches the client, outside it attaches. `--dry-run` prints the tmux commands; without a terminal a name is required.

![pick a session and jump to it](assets/demo-switch.gif)

## Docker containers

List the containers a project needs and `pk` starts them on every open (new session or attach), before the panes boot:

```jsonc
"shop": {
  "root": "~/projects/shop",
  "containers": ["shop-db", "shop-redis"],   // docker container names (docker ps -a)
  "layouts": { "panes": ["bun run dev"] }
}
```

Any other **running** container that publishes a host port one of them needs is stopped first (`docker stop`, never removed). Three projects each with a postgres on `5432`: whichever you open gets the port. Containers must already exist (`docker compose up` once, or `docker create`). `pk add` and `pk edit` list all containers (running or not, with their ports) in a picker; `pk edit` preselects the configured ones. Or write `containers` in the config by hand.

It all happens in the `pk` call itself, no extra pane or window: the `Stopping …` / `Starting …` lines are printed before the session opens, and the panes start right after `docker start` returns (it does not wait for healthchecks).

![pk shop takes port 5432 from blog, pk up blog takes it back](assets/demo-containers.gif)

Switching back: in the older session run `pk up`. It takes the ports back, stopping the newer project's containers. It uses the session you're in (and its running layout), else the project of `$PWD`, or `pk up <project>`.

A layout's `containers` replace the project's. Docker missing, a container not found or failing to start is a warning: the session still opens. `--no-containers` skips it all.

## Existing sessions

If the session is already running, `pk` asks:

```
Session "shop" is already running (layout: be). [a]ttach / [r]ecreate with layout "fe" / [c]ancel
```

Enter attaches. `--attach` and `--fresh` skip the question; without a terminal (scripts) one of them is required.

![attach or recreate a running session](assets/demo-existing.gif)

## Shell completion

```sh
# ~/.zshrc
eval "$(pk completions zsh)"
```

Completes projects and subcommands, the layouts of a project, running sessions first after `pk kill` and `pk switch`, and flags. Reads the config live, so new projects show up right away.

![tab completion for projects and layouts](assets/demo-completion.gif)

## Troubleshooting

| Problem | Fix |
|---|---|
| `tmux ... failed` / odd errors | `tmux -V` must be ≥ 3.2 (needs `-e` and `-l <n>%`) |
| command typed but mangled or not run | a prompt theme (p10k instant prompt) ate the early input: set `"sendDelayMs": 300` |
| command shows up twice in a pane | same cause, cosmetic: p10k echoes keys typed before zsh is ready; `sendDelayMs` hides it |
| `Missing paths for …` | `root` or a pane `cwd` doesn't exist; paths are listed |
| WSL | works the same; run `pk` from the WSL shell, not from Windows Terminal's PowerShell profile |

## Development

```sh
bun install          # also installs the lefthook pre-commit (biome + tsc)
bun link             # `pk` from this checkout
bun run check        # everything CI runs
```

`bun run check` runs lint, format check, typecheck, unit tests with coverage gates (≥ 95 % lines for `src/config`, `src/layout`, `src/util`, args/decide; ≥ 80 % overall), integration tests, the build, the `dist/` and `schema.json` drift checks and the e2e tests.

- **Unit** (`test/unit`): pure functions and commands against an in-memory tmux.
- **Integration** (`test/integration`): real tmux, one server per test, a temp `HOME`, panes running `test/fixtures/fake-dev.sh`. Needs tmux and zsh.
- **E2E** (`test/e2e`): `node dist/pk.js` plus an `npm pack` → global install → uninstall round trip.

Hooks for tests and demos:

| Env | |
|---|---|
| `PK_TMUX_SOCKET=<name>` | every tmux call gets `-L <name>` |
| `PK_CONFIG=<path>` | config path override |

`dist/pk.js` is committed so `npm i -g github:…` works without a build: run `bun run bundle` and commit it with your change (the pre-commit hook does this; CI fails otherwise). The script is deliberately not called `build`: npm treats a git dependency with a `build` script as needing a prepare step, which breaks `npm i -g github:…`.

**Demos:** `bun run demos` re-records `assets/demo-*.gif` from `assets/tapes/*.tape` (needs `vhs`, `ffmpeg`, `tmux`, `nvim`, JetBrainsMono Nerd Font; `gifsicle` optional). The tapes use `demo/`: fake projects, fake dev servers and their own tmux server and config.

**Release:** automatic. Every push to `main` that passes CI is tagged and published, versioned from conventional commits since the last tag (`feat` → minor, `!`/`BREAKING CHANGE` → major, else patch). Pushes that don't change the npm package (tests, CI, docs other than the README) are skipped. The release workflow publishes to npm (trusted publishing, no token) and creates the GitHub Release with `dist/pk.js` and the tarball.

## License

MIT
