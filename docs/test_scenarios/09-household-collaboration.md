# Household collaboration

Use a disposable seeded household and separate browser profiles. The fixture
provides Ibrahim (owner), Alfred (member), and Talia (viewer), with the shared
fixture password documented in `apps/web/e2e/step2.spec.ts`. Use the seeded
`HDMI cable, 2 m` and do not change real household data.

## COLLAB-01 Resolve simultaneous edits

**Goal and category.** Preserve a person's work when two household members edit
the same field at once; concurrent actions and error recovery.

**Preconditions and inputs.** Sign in as Ibrahim and Alfred in separate
profiles. Open the seeded cable in both. Use model values `Playtest owner` and
`Playtest member`.

1. In both profiles, open Edit before saving either change. Enter the owner
   value in Ibrahim's form and the member value in Alfred's form.
2. Save Alfred's form, then save Ibrahim's older form. Inspect the conflict
   dialog and compare both values and the named editor.
3. Choose the member's value, save, and reload both views. Repeat using fresh
   edits and choose the owner's value this time.

**Expected and observe.** The later save offers an understandable choice
instead of silently losing the other change. The selected value survives a
reload in both profiles. Cancel a conflict if offered and check whether the
unsaved draft remains available.

## COLLAB-02 View a shared item with limited access

**Goal and category.** A viewer can inspect shared inventory without being
offered edits or private prices; permissions and cross-screen consistency.

**Preconditions and inputs.** Sign in as Talia in a fresh profile and Ibrahim
in another. Use the seeded HDMI cable and its shared location.

1. As Ibrahim, open the cable and note its visible purchase information.
2. As Talia, navigate to the same cable through search or browsing. Inspect the
   purchase section and all visible actions, including the Actions menu.
3. Reload the cable and return through browser history.

**Expected and observe.** The viewer can find and reopen the record, receives
the visible explanation that price is hidden, and is not offered Edit or Move.
Navigation remains usable. Do not attempt to bypass the visible controls.

## COLLAB-03 Loan and return an item

**Goal and category.** Track a household item's loan through return and undo;
cross-screen consistency and recovery.

**Preconditions and inputs.** Seeded owner Bruce and the seeded Catan item in
the disposable household. Use only the existing synthetic borrower.

1. Find Catan and inspect its current loan and borrower. Open the corresponding
   loan or reminder from the visible navigation.
2. Mark the loan returned, then use the visible Undo action. Reload and inspect
   the item and loan list.
3. Mark it returned again and confirm the status on both screens.

**Expected and observe.** Return and Undo each update the item and loan views
consistently, without duplicate loans or an unexplained loss of the borrower.
The result remains after reload.
