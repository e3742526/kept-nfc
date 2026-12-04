# SheepKeep documentation

## Operate SheepKeep

- [Build and run from source](../README.md#run-from-source)
- [Set up HTTPS on a home network](../apps/docs/src/content/docs/install/home-network.md)
- [Upgrade an installation](runbooks/upgrade.md)
- [Configure permanent QR and NFC labels](runbooks/device-labels.md)
- [Thermal printer profiles, stock and calibration](runbooks/thermal-printing.md)
- [Raspberry Pi print bridge for a USB thermal printer](runbooks/raspberry-pi-print-bridge.md) (not yet run on hardware)
- [Back up and restore an installation](runbooks/backup-restore.md)
- [Run a restore drill](runbooks/restore-drill.md)
- [Prepare a release](runbooks/release.md)
- [Inspect the inherited GitHub settings preset](runbooks/repo-settings.md)
- [Release notes](releases/)

## Build and test

- [Contributor guide](../CONTRIBUTING.md) and [local setup](../apps/docs/src/content/docs/developers/local-setup.md)
- [iPhone setup and development](../apps/ios/README.md)
- [iPhone and NFC acceptance checklist](runbooks/nfc-mvp.md)
- [Manual test scenarios](test_scenarios/README.md)

## Pilot work

- [iPhone and NFC qualification](mvp1/status.md)
- [Visual retrieval qualification and measurements](mvp1/visual-retrieval-plan.md)

## Engineering records

- [Implementation and workflow diagrams](IMPLEMENTATION_DIAGRAMS.md)
- [NFC MVP1 integration contract](mvp1/integration-contract.md)
- [Native inventory workflows](mvp1/native-inventory-workflows.md), [iOS handoff](mvp1/ios-handoff.md), and [backend handoff](mvp1/backend-handoff.md)
- iPhone performance records. [Image pipeline](mvp1/ios-image-pipeline.md), [camera and scanning](mvp1/ios-camera-phase2.md), [native AI photo preparation](mvp1/ios-phase3-native-ai.md), [sync and transfers](mvp1/ios-phase5-sync.md), and [startup and Browse](mvp1/ios-phase7a-ui-startup.md)
- [Native printing engine plan and results](mvp1/native-printing-plan.md)
- [NFC software design and iPhone mockups](mvp1/design/README.md)
- Optimization reviews from November 24, 2026. [Detailed report](optimization/2026-11-24-muse-gem-neon.md) · [Shorter review](optimization/2026-11-24-muse-spark.md)

The [documentation site source](../apps/docs/src/content/docs/) lives with the docs app. Shared
project artwork lives in [`docs/assets/`](assets/). Keep local audit notes in the ignored
`docs/audits/` directory and scratch files in `.tmp/`.

See the [upstream and modification notice](../UPSTREAM.md) for the Kept history retained with this fork.
