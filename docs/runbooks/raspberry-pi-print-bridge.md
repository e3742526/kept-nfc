# Raspberry Pi print bridge for a USB thermal printer

An iPhone cannot print to a USB label printer directly. A Raspberry Pi next to the printer can
run CUPS, the standard Linux print server, and share the printer on your local network over IPP.
iPhones then find it in the system print sheet (AirPrint), and computers can add it like any
network printer. SheepKeep needs no custom server for this: it sends an exact-size PDF to the
system print sheet, and CUPS converts it for the printer.

This page uses the LOSRECAL ITPP128, which identifies over USB as a 4BARCODE 4B-2054M and speaks
TSPL2 at 203 DPI. The same steps fit other printers that have a CUPS driver for Linux on ARM.

> **Status:** these steps follow the CUPS and driver documentation and have not yet been carried
> out on a Raspberry Pi with the reference printer. Record your results in the acceptance checks
> at the end.

## What you need

- A Raspberry Pi running Raspberry Pi OS (64-bit), on the same network as your phones.
- The printer connected to the Pi by USB.
- The open-source 4BARCODE CUPS filter (MIT licence):
  [glaucusec/4barcode-macos-driver](https://github.com/glaucusec/4barcode-macos-driver). It is
  written for macOS, but its filter is plain C on the CUPS raster API, which is the same on Linux.

## 1. Install CUPS and build the filter

```sh
sudo apt update
sudo apt install cups cups-filters avahi-daemon libcups2-dev libcupsimage2-dev build-essential git
sudo usermod -aG lpadmin "$USER"

git clone https://github.com/glaucusec/4barcode-macos-driver.git
cd 4barcode-macos-driver
git rev-parse HEAD   # note the commit you built
cc -O2 -Wall -o rasterto4barcode-tspl src/rasterto4barcode_tspl.c \
  $(cups-config --cflags) $(cups-config --image --libs)
sudo install -m 0755 rasterto4barcode-tspl /usr/lib/cups/filter/
```

The filter reads CUPS raster pages and writes TSPL2 (`SIZE`, `GAP`, `DENSITY`, `SPEED`, `CLS`,
`BITMAP`, `PRINT`). It sends no firmware or configuration commands.

## 2. Add the label sizes you print

The driver's PPD lists 58 × 38 mm, 2 × 4 in, 4 × 4 in and 4 × 6 in, plus a custom size. A phone
picks from the named sizes a printer advertises, so add the SheepKeep stocks you use. Copy
`resources/4B-2054N-open.ppd` to `sheepkeep.ppd` and add one block per stock next to the
existing `*PageSize`, `*PageRegion`, `*ImageableArea` and `*PaperDimension` entries. For
50 × 20 mm (141.73 × 56.69 points):

```text
*PageSize w142h57/50 x 20 mm: "<</PageSize[141.73 56.69]/ImagingBBox null>>setpagedevice"
*PageRegion w142h57/50 x 20 mm: "<</PageSize[141.73 56.69]/ImagingBBox null>>setpagedevice"
*ImageableArea w142h57/50 x 20 mm: "0 0 141.73 56.69"
*PaperDimension w142h57/50 x 20 mm: "141.73 56.69"
```

The [thermal printing runbook](thermal-printing.md) lists every stock's size in points. Use the
point sizes from that table. A mismatch makes the phone or CUPS scale the label.

## 3. Create and share the queue

```sh
lpinfo -v | grep -i usb          # find the printer's usb:// address
sudo lpadmin -p SheepKeep_Thermal -E \
  -v 'usb://REPLACE/WITH-THE-ADDRESS-ABOVE' \
  -P sheepkeep.ppd \
  -o printer-is-shared=true \
  -o PageSize=w142h57
sudo cupsctl --share-printers
```

`--share-printers` shares the queue with your local network only. Do not forward port 631 on your
router or expose the Pi to the internet. To require a password, add
`-o auth-info-required=username,password` and an `lpadmin -u allow:` list for the people who may
print; the iPhone print sheet asks for the account.

Check that the printer is advertised to phones:

```sh
avahi-browse -rt _ipp._tcp | grep -A3 SheepKeep_Thermal
```

## 4. Print a calibration label

From the Pi, with a calibration PDF exported from SheepKeep:

```sh
lp -d SheepKeep_Thermal -n 1 -o media=w142h57 -o print-scaling=none calibration.pdf
```

Then on the iPhone, open **Thermal printing**, choose **System print dialog** in the printer
profile picker, prepare the calibration label and tap **Print**. Select **SheepKeep_Thermal**,
check that the paper size matches the stock, and print one label.

## Troubleshooting

- **The printer does not appear on the phone.** Check `lpstat -t`, that `avahi-daemon` is
  running, and that the phone and Pi are on the same network segment.
- **The label is scaled or cut off.** The paper size on the print sheet does not match the PDF.
  Add the stock to the PPD as in step 2 and select it.
- **Nothing prints.** Turn on debug logging with `sudo cupsctl --debug-logging`, print again, and
  read `/var/log/cups/error_log` for `rasterto4barcode-tspl` lines. Turn it off afterwards with
  `sudo cupsctl --no-debug-logging`.
- **Blank or faint labels.** Check the roll is direct thermal and loaded print side up, then
  adjust `Darkness` with `lpoptions -p SheepKeep_Thermal -l`.
- CUPS reports when the spooler finished, not what the printer produced. Look at the label before
  confirming the batch in SheepKeep.

## Acceptance checks

Record the Pi model, OS release, driver commit and date for each.

| Check | Result |
| --- | --- |
| Filter builds and runs on the Pi | not yet run |
| Queue appears in the iPhone print sheet | not yet run |
| 50 × 20 mm calibration label: border, ticks and full identifier | not yet run |
| QR on the printed label scans with SheepKeep and the iPhone camera | not yet run |
| 4 × 6 in label at actual size (measure it) | not yet run |
| Ten consecutive labels stay aligned to the gaps | not yet run |
