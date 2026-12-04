---
title: Triage
description: How to submit a SheepKeep change and read its pull request checks.
---

SheepKeep changes go through pull requests against
[e3742526/kept-nfc](https://github.com/e3742526/kept-nfc). GitHub Issues and Discussions
are disabled on this fork. For vulnerability reports, see [handling a security report](/maintainers/security/).

## Pull requests

Follow the [contributor guide](https://github.com/e3742526/kept-nfc/blob/main/CONTRIBUTING.md#branches-and-pull-requests)
and fill in the
[pull request template](https://github.com/e3742526/kept-nfc/blob/main/.github/pull_request_template.md).
Explain what changes for the people who use or run SheepKeep and list the checks you ran.
Use a Conventional Commit title and link a related report if one exists.

### Checks that run on a pull request

The [CI workflow](https://github.com/e3742526/kept-nfc/blob/main/.github/workflows/ci.yml)
runs focused or full checks based on the files changed. For local reproduction, see
[runbooks and scripts](/maintainers/runbooks/#ci-local-step-by-step).

The [docs workflow](https://github.com/e3742526/kept-nfc/blob/main/.github/workflows/docs.yml)
checks the configuration reference and builds the site, including the internal link check.
The release workflow checks for successful CI on the tagged commit on `main`.
