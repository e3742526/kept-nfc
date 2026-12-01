# SheepKeep

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sheepkeep-lockup-dark.svg">
  <img src="docs/assets/sheepkeep-lockup-light.svg" alt="SheepKeep" width="300">
</picture>

SheepKeep is a self-hosted home inventory. Use the web app or the iPhone companion (iOS 18 or
later) to record what you own, where you keep it, and when it moved.

## Features

- Organize items in places and boxes. Check an item's history or last location photo when you
  need to find it.
- Print QR labels or use NFC tags to open the linked record on iPhone.
- Queue labels from item and place pages, or by scanning NFC tags on iPhone. Prepare a queued
  item with its last confirmed print settings.
- Print thermal labels from iPhone to a NIIMBOT B1 Pro over Bluetooth, or use AirPrint or PDF
  export. The current native print engine still needs checks on a physical printer.
  [iPhone printing](apps/ios/README.md#niimbot-b1-pro-printing)
- Capture inventory, photos, and documents offline on iPhone and sync when you reconnect.
- Record an unidentified item in **Lost and Found** on iPhone with at least two photos.
- Search photos by text or by example image with the opt-in visual index.
- Map rooms in 3D with shapes such as adjustable shelving and water purifiers.
  [Map shapes](apps/docs/src/content/docs/users/map-shapes.mdx)
- Use a personal token to manage warranties, vendors, tags, and item lifecycle through MCP, or
  to read a location's map and arrange its rooms.
  [MCP clients](apps/docs/src/content/docs/users/mcp-clients.md)

## Run from source

Install Docker with Compose v2 and Buildx. From a fresh checkout, build the image and initialize
the instance.

```sh
git clone https://github.com/e3742526/kept-nfc.git sheepkeep
cd sheepkeep
docker build --build-arg REVISION="$(git rev-parse HEAD)" -t sheepkeep:local .
echo KEPT_IMAGE=sheepkeep:local >> .env
docker compose run --rm init
KEPT_IMAGE=sheepkeep:local docker compose up -d
```

Choose the address people will use to open SheepKeep. The initializer writes it to `.env` and
prints a setup code. Once the stack is up, open that address and enter the code to create the
first admin account. `KEPT_IMAGE` in `.env` keeps later starts on the image you built.

Use HTTPS for the iPhone app and browser camera features. For an existing installation, keep its
Compose project name, volumes, and public URL. See [HTTPS setup](apps/docs/src/content/docs/install/home-network.md)
and the [upgrade runbook](docs/runbooks/upgrade.md).

## Documentation

- Build the companion app, set up signing, and test on a device. [iPhone setup](apps/ios/README.md)
- Configure labels and run backup or restore procedures. [Operator runbooks](docs/README.md#operate-sheepkeep)
- Set up the development database and run focused checks. [Contributor guide](CONTRIBUTING.md)
- Follow inventory capture, sync, search, labels, and storage through the app. [Mermaid workflow diagrams](docs/IMPLEMENTATION_DIAGRAMS.md)
- Find specifications, design references, and qualification records. [Documentation index](docs/README.md)
- Run the checkout-only **experimental UHF RFID simulator** and review Intel RSP H3000
  commissioning requirements. Reader integration is inactive in SheepKeep.
  [UHF RFID staging](docs/rfid/README.md)

## Repository layout

| Path | Contents |
| --- | --- |
| [`apps/`](apps/) | Web app, server, iPhone app, and documentation site |
| [`packages/`](packages/) | Shared types and schemas, and MCP tool contracts |
| [`docs/`](docs/) | Runbooks, release notes, test scenarios, and engineering references |
| [`scripts/`](scripts/) | Repository checks, release tooling, and verification scripts |
| [`docker/`](docker/), [`charts/`](charts/), [`homeassistant/`](homeassistant/) | Deployment and packaging files |

## Upstream and license

SheepKeep, formerly Kept NFC, is an independent fork of [Kept](https://github.com/keptinventory/kept),
created by [Ibrahim Roshdy](https://github.com/ibrahimroshdy) and developed with its contributors.
See [upstream credits and compatibility](UPSTREAM.md) and the [citation](CITATION.cff).

SheepKeep is licensed under the [GNU Affero General Public License, version 3](LICENSE). The app's
**Source code** link points to the corresponding source, and the image serves third-party notices at
`/notices.txt`. [Security reporting](SECURITY.md)
