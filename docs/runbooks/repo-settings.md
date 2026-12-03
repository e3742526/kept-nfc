# Repository settings

`scripts/repo-settings.sh` carries Kept's GitHub settings preset. Its dry run compares the
selected repository against that preset. Differences in the output describe what the script would
change.

## Inspect the preset

From the checkout, with `jq` and a `gh` account that has repository admin access:

```sh
bash scripts/repo-settings.sh --dry-run --repo e3742526/kept-nfc
```

Use `--only <groups>` to inspect a comma-separated set of settings. Supported groups are:

| Group | What the script compares |
|---|---|
| `merge` | Merge methods, squash commit text, branch cleanup and sign-offs |
| `features` | Issues, Discussions, wiki and projects |
| `metadata` | Description, topics and the homepage URL from the Pages API |
| `security` | Dependency alerts and eligible GitHub security features |
| `actions` | Workflow token permissions and the action allowlist |
| `tag-ruleset` | The release-tag ruleset for `v*` |
| `main-ruleset` | The default branch ruleset, including any required check names |
| `pages` | Pages source and the `github-pages` deployment environment |

Running without `--dry-run` applies the preset to the selected groups. That can enable Issues and
Discussions, replace repository topics, and change rulesets and Pages settings. SheepKeep's
[contributor guide](../../CONTRIBUTING.md#branches-and-pull-requests) and
[release runbook](release.md) describe the fork's workflow.
