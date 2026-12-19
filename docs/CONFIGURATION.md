# Configuration

`ark` needs no configuration. An optional `.arkrc` file sets defaults, and every audit can keep a
short score history.

## `.arkrc`

Place a JSON file named `.arkrc` at the repository root. CLI flags and arguments override it. Only
include the sections you need:

```json
{
  "audit": {
    "repoPath": ".",
    "json": false,
    "output": "docs/agent-readiness-report.md",
    "minScore": 70
  },
  "init": {
    "force": false,
    "repoPath": "."
  },
  "generate": {
    "force": false,
    "repoPath": "."
  }
}
```

An invalid `.arkrc` makes the command exit with an error. Paths in it (`repoPath`, `output`) must
stay inside the repository that holds the file; `--allow-outside` never widens that.

## Where `.arkrc` is loaded from

Config lookup uses the CLI `[repoPath]` argument, not the directory selected later by
`audit.repoPath`:

1. Resolve `[repoPath]` (default `.`, the current working directory).
2. Load `.arkrc` from that directory if present.
3. Merge CLI flags with the loaded config.
4. Resolve the final target repo. An explicit `[repoPath]` wins over `audit.repoPath`;
   `audit.repoPath` applies only when `[repoPath]` is the default `.`.

| Command                   | Which `.arkrc` is loaded | Target repo                                                               |
| ------------------------- | ------------------------ | ------------------------------------------------------------------------- |
| `ark audit` (no path arg) | `.arkrc` in cwd          | `audit.repoPath` from that file, or cwd if omitted                        |
| `ark audit ../other`      | `.arkrc` in `../other`   | `../other` — explicit path wins; `audit.repoPath` in that file is ignored |

The same rule applies to `init` and `generate`. Relative paths inside `.arkrc` (for example
`audit.output`) are resolved from the audited repository root, not from the directory where
`.arkrc` was loaded.

## Score history

Each `ark audit` run appends an entry to `.ark-history.json` in the audited repository (the last 20
entries are kept), and the terminal summary shows the change since the previous run, such as
`(▲ +7 since last run)`. Pass `--no-history` to skip writing it. The file holds only scores and
timestamps; commit it to track progress, or add it to `.gitignore`. Its format is described in
[MIGRATIONS.md](MIGRATIONS.md#score-history-format).

To compare two specific runs instead, save their JSON and use `ark diff`:

```bash
ark audit --json > before.json
# ... make improvements ...
ark audit --json > after.json
ark diff before.json after.json
```
