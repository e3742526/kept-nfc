---
title: Handling a security report
description: The SheepKeep security policy and the process for handling a vulnerability report privately.
---

The [SheepKeep security policy](https://github.com/e3742526/kept-nfc/blob/main/SECURITY.md)
describes how to report a vulnerability in this fork. It currently records that GitHub private
vulnerability reporting is disabled. Keep vulnerability details out of public reports.
For vulnerabilities in Kept itself, see the
[upstream security policy](https://github.com/keptinventory/kept/security/policy).

The [security model](/admin/security-model/) describes the application's defenses.

## Working a report

When a report arrives through a private channel, keep discussion and fixes private until disclosure.

1. **Acknowledge** in the report's thread.
2. **Confirm** it on an instance you operate. The report should name the
   version (`/version` answers it).
3. **Fix it privately.** The report becomes a draft security advisory on GitHub, which can open a
   temporary private fork if needed. Follow the same rules as for any change, including tests,
   the local gate (`bash scripts/ci-local.sh`) and additive migrations.
4. **Release.** Merge the fix to `main` and cut a release the usual way
   ([releasing](/maintainers/releasing/)): a tag starts `release.yml`. The release tooling only
   publishes a version newer than every existing `v*` tag, from a commit on `main`, so a fix ships
   as the next release; there is no backport path to an older line today.
5. **Disclose** on the agreed date: publish the advisory, and credit the reporter in the release
   notes unless they declined.

## Signed releases matter here

A fix is only useful if people can trust the image they pull. From `1.0.0` every release is signed
([signing](/maintainers/signing/)) and users can check it ([verifying a release](/admin/verify-release/)).

## The audit record

Before the fork, Kept had a security review of personal tokens, the API, MCP, OAuth connectors, the
assistant, webhooks, OIDC and semantic search (2026-10-06: 0 high, 5 medium, all fixed with a
test, 19 low left as they are), and an audit of secrets, personal data and attribution across the
whole history before going public. The operator's summary of the threat model is
[the security model](/admin/security-model/).

A review takes one shape: what was reviewed and how, a result line counting findings by severity,
the findings with what was fixed, and how the fixes were verified.
