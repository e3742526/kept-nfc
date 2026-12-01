# Experimental UHF RFID staging

SheepKeep's UHF reader integration is inactive. The experimental code lives in
[`packages/shared/experimental/uhf`](../../packages/shared/experimental/uhf) and is excluded from
the shared production build and package exports. The web app, iPhone bridge, API server and worker
have no entry point for it. Existing manual EPC registration and external scan resolution use
the assigned label's `short_ids.uhf_epc` and follow the label permissions, audit and replacement
rules. [Label workflow](../runbooks/thermal-printing.md#choose-the-label-identity-and-qr-type)

## Run the simulator

From a source checkout on Node 24, run:

```sh
node scripts/uhf-simulator.mjs --simulate
pnpm exec vitest run --project @kept/shared packages/shared/experimental/uhf
```

The standalone command requires `--simulate` and emits an experimental JSON report. Its seeded
fixture emits 20 reads from four synthetic tags. The report shows one deliberately associated
fixture thing, one unregistered tag, and two tags with the same EPC and different TIDs. The run
uses no broker, network, database, or hardware. Exiting discards its observations and associations.

## What is staged

| Component | Status |
| --- | --- |
| Reader and inventory session | Software-tested contract for connection state, capabilities, and batch delivery. The simulator can stop, disconnect, reconnect and replay a seeded session. |
| Identity and retail metadata | Software-tested. Normalization preserves source hex, leading zeroes, and exact bit length. SGTIN-96 and SGTIN-198 decoding returns a GTIN-14 and serial as optional metadata. Other encodings remain usable as raw EPCs. [GS1 EPC Tag Data Standard, §14.6.1](https://ref.gs1.org/standards/tds/2.2.0/#page=163) |
| Observations | Simulator-tested at 100, 600 and 1,000 reads per simulated second. The bounded window coalesces by reader, antenna and tag identity, takes out-of-order reads into account, and reports recent, stale and offline sightings. These are local coverage observations. Expiration or loss of a reader never updates an inventory record. |
| Registration | Simulator-tested against fixture thing and place references. Registration is explicit and can use an EPC or a TID that the adapter identifies as serialized. Distinct TIDs observed for one EPC block EPC-only matching for the rest of the run, including after sightings expire. A dropped sighting suppresses EPC-only matching for the retention window. If the bounded TID evidence fills up, EPC-only matching stays suppressed until the run ends. A single observed EPC alone cannot establish physical uniqueness. |
| Protocol | Generic [JSON-RPC 2.0](https://www.jsonrpc.org/specification) helper tested with an in-memory transport. It correlates requests, bounds pending work and frame size, handles notifications, and cancels on timeout or closure. H3000 topics and payload mappings require evidence. |
| Intel RSP H3000 | Scaffold only. The adapter reports unavailable and has no wire transport. |
| Physical writes, background monitoring, gateway and additional readers | Deferred. There is no tag-writing operation on the reader interface. |

Pass normalized observations from an adapter into the bounded window in batches. A bit string is
MSB-first hex with zero padding in the final partial nibble. A future adapter must distinguish
actual identifier bits from reader word padding and supply the bit length. An opaque TID can help
flag an EPC collision but cannot serve as a registration key. An EPC-only sighting without a TID
can remain ambiguous even after one of the serialized tags is registered.

## H3000 protocol evidence

| Evidence | Finding | Use in this stage |
| --- | --- | --- |
| Manufacturer guide 338088-002, §5.5 | The gateway-to-sensor channel uses JSON-RPC 2.0 over encrypted MQTT. The guide names `get_state`, `get_sw_version`, `start_inventory`, `stop_inventory` and the `inventory_data` indication. [Intel protocol](https://www.manualslib.com/manual/2324342/Intel-Rsp.html?page=21) · [Command table](https://www.manualslib.com/manual/2324342/Intel-Rsp.html?page=23) | Command and indication names are evidence for commissioning. They have no runnable mappings here. |
| Manufacturer guide 338088-002, §§5.5 and 9.4 | Intel lists `set_frequency_plan`, `set_antenna_config`, `set_select`, `set_post_match`, `apply_behavior`, `tag_read_memory`, `tag_write_memory`, `get_tag_database` and `get_bist_results`. [Intel command table](https://www.manualslib.com/manual/2324342/Intel-Rsp.html?page=23) | Capabilities and schemas still need firmware-specific verification. |
| Manufacturer guide 338088-002, §§9.1–9.2 | The sensor discovers the gateway after DHCP. Intel describes using an NFC provisioned root certificate hash and token for mutual authentication and MQTT credentials. In the command table, `connect` is the credential request to the gateway. [Intel provisioning](https://www.manualslib.com/manual/2324342/Intel-Rsp.html?page=31) · [Discovery](https://www.manualslib.com/manual/2324342/Intel-Rsp.html?page=32) | SheepKeep's NFC label workflows have no provisioning role. |
| Intel reference repositories | The NFC reference app is archived under BSD-3-Clause and Intel identifies security issues. The MQTT device service demonstrates EdgeX calls to the **RSP Controller**, and the inventory service is middleware. No code from these projects is incorporated. [NFC reference](https://github.com/intel/rsp-sw-toolkit-nfc) · [EdgeX MQTT service](https://github.com/intel/rsp-sw-toolkit-im-suite-mqtt-device-service) · [Inventory service](https://github.com/intel/rsp-sw-toolkit-im-suite-inventory-service) | These references explain the system boundaries. |
| Unknown | The complete sensor API guide 338178, a usable controller distribution, broker topic layout, credential exchange schemas, firmware compatibility, and any H3000 LLRP support remain unconfirmed. | Keep the physical adapter unavailable. |
| Proposed deployment | A local gateway could own device authentication and MQTT while sending authorized, batched observations to SheepKeep over outbound HTTPS. | Design direction only. |
| Physically verified | No hardware was used in this stage. | Software results are synthetic. |

## Read-only commissioning

1. Confirm the exact model, regulatory region, condition and revision. Match the device label and
   power supply to Intel's documentation, which lists the H3000 as IEEE 802.3af Class 3 PoE.
   [Intel hardware description](https://www.manualslib.com/manual/2324342/Intel-Rsp.html?page=25)
2. Use an isolated local network. Record DHCP and status LEDs, identify the installed firmware
   if accessible, and observe the reader's own authorized discovery traffic. Keep serials,
   credentials and captures in ignored local storage.
3. Obtain the applicable API guide and a supported provisioning method. For a previous-owner
   configuration, missing controller, or firmware mismatch, establish an authorized recovery path
   from supported documentation before attempting enrollment. Keep standard certificate and
   hostname verification enabled.
4. Verify the actual MQTT routes, payload schemas and connection ownership on the isolated network.
   Use per-reader credentials and broker topic access controls. Keep the broker private and strip
   secrets and unrelated tag data from diagnostics.
5. Capture a sanitized state response and one controlled read-only inventory scan. Check the start,
   inventory indications, and stop with one known tag, then an unregistered tag, duplicate EPCs,
   multiple tags, temporary missed reads and a disconnect. Check antenna attribution and coverage
   before treating signal levels as informative. Use new evidence to define adapter mappings.
6. Before wiring a gateway to the existing API, define location-scoped authorization, retention
   and limits, bounded reconnect and offline buffering, and the handling of ambiguous identifiers.
   Any later physical write path requires its own enablement and verification of isolated target
   selection, explicit confirmation and readback. An uncertain write result requires inspection
   before a retry.
