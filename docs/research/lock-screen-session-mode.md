# Keeping SnapTile running on the lock screen: what GNOME and its reviewers allow

> Superseded 2026-12-14: the extensions.gnome.org review of 1.1.6 rejected `unlock-dialog` for
> SnapTile (ADR 0024). Kept as the record of what was measured.

Date: 2026-12-05. Ticket: "Window memory survives screen lock and suspend".
Sources (read 2026-12-05):

- Review guidelines, section "Session Modes" and the metadata.json table:
  https://gjs.guide/extensions/review-guidelines/review-guidelines.html
- Session modes: https://gjs.guide/extensions/topics/session-modes.html
- Anatomy of an extension, metadata.json `session-modes`:
  https://gjs.guide/extensions/overview/anatomy.html

Measured in the headless GNOME Shell of the dev stack, GNOME Shell 50 and 51 (section 4).

## 1. What the review guidelines ask

- `unlock-dialog` is allowed "in rare cases" where an extension must keep running while the
  screen is locked. To be approved:
  - it "MUST be necessary for the extension to operate correctly";
  - "All signals related to keyboard events MUST be disconnected in `unlock-dialog` session mode";
  - "The `disable()` function MUST have a comment explaining why you are using `unlock-dialog`."
- "Extensions MUST NOT disable selectively": `disable()` must still clean up everything when it
  is called, whatever the session mode.
- Nothing is said about UI, windows or other signals. The session-modes page only suggests that
  an extension "may want to disable UI elements when the session is locked".
- `"session-modes": ["user"]` alone must be dropped (it is the default). SnapTile 1.0.1 removed
  it for that reason. The pages give their rules no numbers; the label "EGO-M-005" in that
  commit does not appear on them.

## 2. How a lock is seen

- `Main.sessionMode` emits `updated` when the mode changes. The documented test for "the user's
  session is shown" is `currentMode === 'user' || parentMode === 'user'` (GNOME may use custom
  modes based on `user`); the lock screen is `currentMode === 'unlock-dialog'`.
- GNOME "may call `disable()` and `enable()`" on the change between `user` and `unlock-dialog`
  even for an extension that declares both, so `disable()` must stay safe at any time.

## 3. What SnapTile has that reacts to the keyboard

Only the Third shortcuts (`Main.wm.addKeybinding`, ADR 0014). They already work only in
`Shell.ActionMode.NORMAL`, so they never fired on the lock screen, but the guideline asks for
them to be disconnected. Drag-to-snap, the window memory, the Window look and the Window margin
use window and grab signals, not keyboard signals.

`Main.wm.removeKeybinding` does not delete the shortcut from GNOME's list of allowed shortcuts:
it sets its modes to `Shell.ActionMode.NONE` (seen in the shell's own code on GNOME 50 and 51).

## 4. Measured: what a lock does to an extension

The headless shell has no lock screen (`Main.screenShield` is null). Locking was done the way the
screen shield does it, `Main.sessionMode.pushMode('unlock-dialog')`, and unlocking with
`popMode('unlock-dialog')`. Same result on GNOME 50 and 51:

| metadata.json                         | while locked | after unlocking               |
|---------------------------------------|--------------|-------------------------------|
| no `session-modes` (SnapTile 1.1.5)   | inactive     | active, a new instance        |
| `"session-modes": ["user", "unlock-dialog"]` | active | active, the same instance |

So without `unlock-dialog` everything SnapTile holds only in memory is lost on every lock and
suspend (suspend locks the screen first when screen locking is on, GNOME's default), and SnapTile starts again
as if the session were new.

A window opened while locked is not shown on the stage until the screen is unlocked (the smoke
test cannot wait for it to be shown), but it is created and mapped by Mutter, so SnapTile can put
it in place.

## Conclusion

Declaring `unlock-dialog` is allowed for SnapTile: the window memory cannot work correctly
without it (ADR 0022). Required in return: remove the Third shortcuts while locked, and a comment
in `disable()` saying why.
