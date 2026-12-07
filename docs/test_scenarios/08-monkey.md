# Monkey runs

A monkey run puts ordinary taps, typing and navigation in an unplanned order.
Use a fresh seed for each run. Replay a finding from the recorded actions on
a fresh fixture with the same starting state.

## Rules for every monkey run

**Make the script.** Generate a seed and a 60-step script, then copy both into
the report before the first step:

```sh
SEED=$(od -An -N4 -tu4 /dev/urandom | tr -d ' ')
echo "seed $SEED, fixture monkey-$(echo "$SEED" | tr 0-9 a-j)"
awk -v s="$SEED" 'BEGIN { srand(s); for (i = 1; i <= 60; i++)
  printf "%2d  where=%2d  do=%2d  junk=%d  pick=%2d\n", i,
    int(rand()*12)+1, int(rand()*10)+1, int(rand()*6)+1, int(rand()*100) }'
```

Record the generated rows and the actual actions. The same seed can recreate
the rows on the same `awk` implementation, but the action log also captures
which controls were available and what was skipped.

**Use a fixture of its own.** From `apps/web`, start a seeded fixture used only
by this run, under the fixture name printed above:
`node --conditions=kept-dist e2e/serve.mjs <fixture name> <unused port> --seed
--ai-mock`. Everything in it is disposable, and it is dropped when the process
stops. Never point a monkey at a shared, staging or production server.

**Read each line.** `where` selects the screen from the card's table.
`do` selects the action, and `junk` selects the text from the junk table.
`pick` selects among visible, enabled controls for ordinary reversible actions.
List them in reading order (top to bottom, then start to end) and choose index
`floor(pick × count ÷ 100) + 1`. Exclude deletion, privileged settings, sign-out,
sharing, printing, and actions that send data outside the fixture. If a screen,
field, safe control, or action is unavailable, log the skip and move on. Log
the row, actual control and input, and what you saw at each step.

**Junk table.**

| junk | Text to type or paste |
| --- | --- |
| 1 | A 10–40 character keyboard mash, such as `qwpoe;;''kzz]]` |
| 2 | `🦆🦆 زينة é̀ 中文 👩🏽‍🔧 Ω` |
| 3 | Spaces, a tab and three newlines only |
| 4 | One of `-0`, `1e309`, `00012`, `NaN`, `٣`, `1,5` or `999999999999`, chosen in order by `pick` |
| 5 | 1,200 characters of filler text that end with the seed |
| 6 | `Blue box #4 — socks? (maybe!)` |

**Answering dialogs.** Cancel destructive, external, privileged, or unclear
prompts. Dismiss share sheets, print dialogs, system permissions and file
pickers. Use the library's explicit cards for deletion, sign-out and sharing.

**When something breaks.** A crash, blank screen, error page, spinner that
lasts more than 15 seconds, missing tab bar, or a screen with no way back
counts as a finding. Record the step, take a screenshot and copy the logs.
Then recover through normal controls if doing so preserves the evidence.
Stop the sequence on unexpected data exposure, unsafe effects, or a host/tool
block. Record a tool block as a blocker.

**Checkpoints.** After steps 20, 40 and 60, go back to Home without typing
anything. Note the sync status line and the Home counts, and check that the
last step's action either finished or was clearly cancelled.

**After the run.** Reconnect if needed and wait for sync. Then check:

- No item or box exists twice because of one Save.
- Every saved record whose text came from the junk table looks the same in
  web inventory, search and History as it did on the phone.
- **More → Recent capture batches** has no **Needs attention** entry the log
  cannot explain.
- **More → Logs** and the browser console have no unhandled errors.
- The seeded records the log never touched are unchanged.

Stop only the fixture you started.

## MONKEY-01 iPhone monkey

**Goal and category.** Exploratory seam testing of the native app with
random navigation, input and interruption.

**Preconditions and inputs.** Simulator signed in to this run's fixture as in
IOS-01, a synthetic photo and a small PDF in the Simulator, and the script
for this run. Allow 30–45 minutes.

| where | Screen to go to |
| --- | --- |
| 1–2 | Stay on the current screen |
| 3 | **Home** tab |
| 4 | **Browse** tab |
| 5 | **Scan** tab |
| 6 | **Printer** tab |
| 7 | **More**, then an eligible visible row that `pick` selects |
| 8 | Home → **Add manually** |
| 9 | Home → **Add with camera** |
| 10 | Home → **Add to bin** |
| 11 | A record from **Recently used boxes**, or from Browse when that list is empty |
| 12 | **Assistant** in the header |

| do | Action |
| --- | --- |
| 1 | Tap the selected control |
| 2 | Tap the selected control three times as fast as possible |
| 3 | Type the junk into the nearest text field, then tap the selected control |
| 4 | Type the junk, then go Back at once, before anything finishes |
| 5 | Start typing the junk, then tap another tab halfway through |
| 6 | Open the selected control, then dismiss what opens by swiping down, tapping outside it or choosing **Cancel** |
| 7 | Send the app to the background with Shift-Command-H, wait 3–10 seconds and reopen it. |
| 8 | Rotate with Command-Left Arrow, or switch appearance with Shift-Command-A, alternating |
| 9 | Scroll down and back up on the current screen |
| 10 | Back out one screen, then reopen it using visible navigation |

**Expected and observe.** The app never crashes, shows a blank web view or
gets stuck without a way back to Home. Every tap that saves something saves it
once. Junk text is accepted, trimmed or refused with a message,
but never changes the layout so much that a control becomes unreachable.
After relaunch, the app returns to a sensible screen and keeps drafts it said
were saved.

## MONKEY-02 Browser monkey

**Goal and category.** Exploratory seam testing of the web app with random
navigation, keyboard use, reloads and resizing.

**Preconditions and inputs.** A fresh browser profile signed in to this run's
fixture as the seeded owner, a 1280 px window, the browser console open, and
the script for this run. Allow 30–45 minutes. Dismiss an alert or confirmation
through the browser's normal control. If the tool cannot do that, record the
step as blocked.

| where | Screen to go to |
| --- | --- |
| 1–2 | Stay on the current screen |
| 3 | Home |
| 4 | The search field |
| 5 | A location's places or map |
| 6 | Cable box |
| 7 | HDMI cable, 2 m |
| 8 | **Labels**, viewing the list or print queue |
| 9 | Settings, viewing the appearance or display section |
| 10 | Trash |
| 11 | Assistant |
| 12 | Add a thing from wherever the current screen offers it |

| do | Action |
| --- | --- |
| 1 | Click the selected control |
| 2 | Triple-click the selected control |
| 3 | Type the junk into the nearest field and press Enter |
| 4 | Type the junk, then press the browser's Back button at once |
| 5 | Press 5–15 keys at random from Tab, Shift-Tab, Escape and the arrow keys |
| 6 | Open the selected control, then dismiss what opens with Escape or a click outside it |
| 7 | Reload, or use the browser's Back and Forward buttons, alternating |
| 8 | Resize between 375 px and 1280 px wide, or zoom to 200% and back, alternating |
| 9 | Open the current page in a second tab and switch between the two tabs |
| 10 | Clear a visible text field, then tab to the next control |

**Expected and observe.** No step produces an unhandled error page, a console
error, or a screen without navigation. Focus stays visible and Escape closes
whatever is on top. Reload, Back and Forward give the same screen and data
each time. Two tabs show the same data after a reload, and a stale tab's edit
is refused with a clear message rather than silently overwriting newer data.
Junk text shows as plain text everywhere, including headings, search results,
labels and History.
