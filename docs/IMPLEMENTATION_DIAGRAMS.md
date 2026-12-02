# SheepKeep implementation diagrams

These diagrams follow the web app and iPhone companion through the current implementation.
Each diagram links to the code or runbooks that explain its steps.

- [Repository map](#repository-map)
- [Runtime and persistence](#runtime-and-persistence)
- [Add inventory and sync](#add-inventory-and-sync)
- [Find items and scan labels](#find-items-and-scan-labels)
- [Print and program labels](#print-and-program-labels)
- [Upload and retrieve files](#upload-and-retrieve-files)
- [Export and import a location](#export-and-import-a-location)
- [Verify app changes](#verify-app-changes)

## Repository map

```mermaid
flowchart LR
    root["SheepKeep repository"]
    root --> code["Application code"]
    code --> web["apps/web · Web and iPhone UI"]
    code --> ios["apps/ios · iPhone shell and bridge"]
    code --> server["apps/server · API, jobs and CLI"]
    code --> shared["packages · Shared contracts and MCP"]
    root --> docs["Documentation"]
    docs --> site["apps/docs · User, admin and developer guides"]
    docs --> repo["docs · Runbooks, diagrams and test scenarios"]
```

Evidence · [Repository layout](../README.md#repository-layout),
[iPhone build](../apps/ios/README.md), [documentation index](README.md).

## Runtime and persistence

The API is the shared source of inventory state. The web and iPhone apps keep local copies for
offline use.

```mermaid
flowchart TD
    web["Browser or PWA"] <-->|"cached inventory and queued changes"| indexed[("IndexedDB")]
    ios["iPhone app · Bundled React UI"] <-->|"hardware and device storage"| bridge["Capacitor and Swift bridge"]
    bridge <--> native[("NativeStore · SQLite and local originals")]
    web -->|"HTTPS"| api["Fastify · Web app and inventory API"]
    ios -->|"HTTPS via native transport"| api
    mcp["MCP client"] -->|"/mcp"| api
    api -->|"scoped reads and writes"| db[("Postgres · Inventory and history")]
    api -->|"enqueue"| jobs[("pg-boss queue in Postgres")]
    jobs --> worker["Background workers"]
    worker -->|"read and write results"| db
    api --> blobs[("Originals and renditions · Disk or S3")]
    worker --> blobs
    worker -.-> provider["Optional AI and visual search providers"]
```

Evidence · [Server startup](../apps/server/src/main.ts),
[runtime architecture](../apps/docs/src/content/docs/developers/architecture.md),
[web offline store](../apps/web/src/offline/db.ts),
[native platform adapters](../apps/web/src/native/adapters.ts),
[native outbox storage](../apps/ios/NativeStore/Sources/KeptNativeStore/Outbox.swift).

## Add inventory and sync

On iPhone, the **+** on a recently used container opens capture with that container selected.
Photo assist can suggest entries for the user to review before saving. The web PWA has its own
IndexedDB queue and follows the same files-before-operations order.

```mermaid
flowchart TD
    manual["Add item"] --> destination["Use or change the suggested destination"]
    destination --> draft["Enter details or review photo suggestions"]
    shortcut["Add here or recent container +"] -->|"Destination already selected"| draft
    draft --> save["Save capture and any originals to the iPhone outbox"]
    found["Lost and Found"] --> foundPhoto["Take or choose at least one photo"]
    foundPhoto --> foundDetails["Describe the item and enter where it was found and where it is kept"]
    foundDetails --> save
    save --> ready{"Ready to sync?"}
    ready -->|"Offline or blocked"| pending["Keep the capture on device"]
    pending -->|"Retry"| ready
    ready -->|"Ready"| upload["Upload any originals and verify the response"]
    upload -->|"Files confirmed or none needed"| ops["Submit stable operations to /api/v1/sync/ops"]
    upload -->|"Upload fails"| pending
    ops --> answer{"Server outcome"}
    answer -->|"Records and files confirmed"| saved["Complete the capture and refresh local inventory"]
    answer -->|"No answer yet"| pending
    answer -->|"Rejected or needs review"| review["Keep the affected entry and originals for review"]
    review -->|"Destination can safely change"| retarget["Change box"]
    retarget --> ready
    review -->|"Retryable failure"| ready
```

Replay checks the account, server capabilities, and restore epoch. Retries reuse the same operation
IDs, so the server can return the original result for an operation it has already applied.
The pending list also lets you edit an unaccepted photo review and preview saved originals.

Evidence · [Recent container action](../apps/web/src/native/home.tsx),
[iPhone capture and review](mvp1/native-inventory-workflows.md#photo-review),
[Lost and Found](mvp1/native-inventory-workflows.md#lost-and-found),
[native replay](../apps/web/src/native/outbox.ts),
[web upload, replay and snapshot pull](../apps/docs/src/content/docs/developers/offline-sync.md#the-queue-and-how-it-replays).

## Find items and scan labels

Home puts text search, photo search and label scanning together. A cached label match reflects the
last synced inventory. Photo search uses the location's opt-in photo index and is disabled offline.

```mermaid
flowchart TD
    start["Home search"]
    start --> textSearch["Search by text or browse"]
    textSearch --> inventory["Search the server or use the available offline copy"]
    inventory --> results["Show matching records and their paths"]
    start --> imageSearch["Search photos by text or example image"]
    imageSearch --> index["Query eligible indexed photos on the server"]
    index --> evidence["Show possible matches with photo evidence"]
    start --> scan["Scan QR, UPC or NFC on iPhone"]
    scan --> resolve{"Resolve the label with the server or cached codes"}
    resolve -->|"Assigned"| record["Open the item, box or place"]
    record -->|"UPC match without an RFID tag"| offer["Offer NFC assignment once"]
    resolve -->|"Eligible blank"| claim["Offer to claim the label"]
    resolve -->|"Multiple matches"| matches["Choose a matching record"]
    resolve -->|"Unavailable or unresolved"| status["Show scan status"]
    status -->|"Search inventory"| textSearch
    results --> record
    evidence --> record
    matches --> record
```

Evidence · [Search behavior](../apps/docs/src/content/docs/users/search.md),
[native inventory cache](../apps/web/src/native/inventory.ts),
[Home and scanner actions](../apps/web/src/native/main.tsx),
[native label resolver](../apps/web/src/native/labels.ts),
[visual search query](../apps/server/src/visual-search/query.ts).

## Print and program labels

Single-label PDFs use the selected dimensions. Batch printing uses the chosen printer stock or
sheet layout. Reprinting an existing label keeps its code and destination link.

```mermaid
flowchart TD
    start["Item, box or label batch"] --> choice{"How will the label be used?"}
    choice -->|"Single QR"| size["Select Label size on iPhone"]
    size --> pdf["Generate and share a QR PDF at that size"]
    pdf -->|"Share QR and write NFC"| nfc["Inspect a tag for the same label link"]
    choice -->|"Batch"| batch["Open a label batch or prepare one from the print queue"]
    scan["Print queue · Scan an NFC tag"] -->|"Linked record"| queue["Add the record to the print queue"]
    queue -->|"Optional"| remembered["Use size, template and type from the last confirmed print"]
    remembered --> batch
    queue --> batch
    batch --> layout["Choose sheet layout or thermal stock"]
    layout --> print["Print or share the batch"]
    print -->|"For print queue entries"| confirm["Confirm successful printing to clear the entries"]
    choice -->|"NFC only"| nfc
    nfc -->|"Writable and ready"| write["Approve the write and read back the link"]
    nfc -->|"Already verified"| tagged["Tag is ready to scan"]
    nfc -->|"Skip NFC"| skipped["Return to label options"]
    write -->|"Verified"| tagged
    write -->|"Uncertain"| recheck["Verify tag now"]
    recheck --> nfc
    recheck -->|"Skip NFC"| skipped
```

Evidence · [Single-label size control](../apps/web/src/native/label-pdf-controls.tsx),
[combined print and write flow](../apps/web/src/native/label-panel.tsx),
[print queue](mvp1/native-inventory-workflows.md#print-queue),
[thermal stock and calibration](runbooks/thermal-printing.md),
[label links and NFC acceptance](runbooks/device-labels.md).

## Upload and retrieve files

The server preserves original bytes. Eligible images get smaller renditions for display, and
eligible attachments can feed background text extraction or visual indexing.

```mermaid
flowchart TD
    source["Photo or document"] --> receive["Stream to temporary storage and verify size and SHA-256"]
    receive --> inspect["Identify file type and look for an existing upload"]
    inspect -->|"Same file in this location"| metadata[("File record and rendition metadata")]
    inspect -->|"New file"| derive["Create supported image renditions"]
    derive --> blobs[("Store original and available renditions")]
    blobs --> metadata
    metadata --> attach["Link the file to an inventory record"]
    attach -.-> jobs["Background PDF text extraction or photo indexing"]
    open["Open a preview or download an original"] --> access["Check access and choose the rendition"]
    attach --> open
    access --> url["Issue a signed file URL"]
    url -->|"Local disk"| serve["SheepKeep streams the file"]
    url -->|"S3"| bucket["Download from the object store"]
```

Evidence · [Upload and checksum](../apps/server/src/files/upload.ts),
[ingest and deduplication](../apps/server/src/files/ingest.ts),
[photo indexing from attachments](../apps/server/src/files/routes.ts),
[PDF text scheduler](../apps/server/src/files/pdf-backfill.ts),
[local downloads](../apps/server/src/files/serve.ts),
[S3 downloads](../apps/server/src/storage/s3.ts).

## Export and import a location

Location exports are portable ZIP files. Whole-server recovery follows the separate
[backup and restore runbook](runbooks/backup-restore.md).

```mermaid
flowchart TD
    location[("Inventory location and files")] --> request["Request a location export"]
    request --> exportJob["Worker builds a ZIP with inventory, media and a readable copy"]
    exportJob --> download["Download the completed ZIP"]
    download --> incoming["Choose a SheepKeep ZIP, Homebox export or CSV"]
    other["External CSV or Homebox ZIP"] --> incoming
    incoming --> check["Check the import and review what will change"]
    check --> confirm["Confirm the destination and start import"]
    confirm --> importJob["Worker imports records and available files"]
    importJob -->|"Interrupted"| resume["Resume from saved progress"]
    resume --> importJob
    importJob -->|"Complete"| target[("Destination inventory")]
```

Evidence · [Import and export guide](../apps/docs/src/content/docs/users/import-export.md),
[export worker](../apps/server/src/exports/job.ts),
[archive import worker](../apps/server/src/imports/kept/job.ts).

## Verify app changes

Start CI when the change is ready for review. Use its run time to playtest the affected workflow,
including physical checks for NFC and printed labels where applicable.

```mermaid
flowchart TD
    change["Implementation change"] --> local["Run focused automated checks"]
    change --> manual["Playtest affected workflow with fixtures"]
    manual -->|"Hardware path"| device["Check the iPhone, tag or printed label"]
    change --> ci["Submit the change to GitHub CI"]
    ci --> general["Lint, type checks and applicable server and web jobs"]
    ci -->|"iOS changes"| ios["Bundled UI tests and simulator build"]
    ci -->|"Public repository"| docs["Build the docs site and check links"]
```

Evidence · [Contributor workflow](../CONTRIBUTING.md),
[manual test scenarios](test_scenarios/README.md),
[device acceptance](runbooks/nfc-mvp.md),
[general CI](../.github/workflows/ci.yml),
[iOS CI](../.github/workflows/mvp1-ios.yml),
[docs CI](../.github/workflows/docs.yml).
