# SnapTile keeps running on the lock screen

Status: replaced by ADR 0024 (2026-12-14; the extensions.gnome.org review rejected the session
mode). Was: accepted (2026-12-03, maintainer decision on the ticket "Window memory survives screen
lock and suspend": keep running through the lock screen if no GNOME convention forbids it;
checked 2026-12-05 in `docs/research/lock-screen-session-mode.md`). Changes the part of ADR 0020
that says GNOME disables SnapTile on every lock and suspend.

## Problem

`metadata.json` declared no session modes, so GNOME disabled SnapTile on every screen lock (and
suspend, which locks first) and enabled a new instance on unlock. ADR 0020 already stopped
disabling from saving anything, but every lock still:

- lost what the window memory knows only while it runs: which window the user placed in which
  Tile, the opening size it follows (ADR 0015), windows still waiting for their place, the user
  changes waiting for the monitors' names (ADR 0012), and the shared record of tiled windows
  (ADR 0008);
- on unlock took every window within reach of a Tile for a tiled one (as after a real start of
  SnapTile). Every free window as large as the work area sits exactly where the whole-screen Tile
  puts a window (ADR 0018), so it was recorded as tiled, saved as a Tile at the user's next change
  and resized when dragged out;
- treated windows opened while locked as already open, so they never got their remembered place.

## Decision

- `metadata.json` declares `"session-modes": ["user", "unlock-dialog"]`. SnapTile keeps running
  while the screen is locked; a lock no longer disables it. The review guidelines allow this when
  the extension needs it to work correctly, which the window memory does: its state cannot be read
  back from the windows.
- As the guidelines ask: the Third shortcuts (the only thing that reacts to the keyboard) are
  removed while the screen is locked and added again on unlock (`KeyboardTiling`, following
  `Main.sessionMode`), and `disable()` carries a comment saying why `unlock-dialog` is used.
- Everything else keeps running unchanged while locked: drag-to-snap (nothing can be dragged on
  the lock screen), the window memory (a window opened while locked is placed), the Window look
  and the Window margin. The notification about GNOME's edge tiling is not touched.
- `disable()` still cleans up everything whenever GNOME calls it (the guidelines say it may also
  call it on a lock); nothing is skipped depending on the session mode.

## Consequences

- Locking and unlocking, and suspend, leave the window memory and the tiled windows as they were.
- A window opened while the screen is locked is placed at once; it is shown on unlock.
- The ticket listed drag-to-snap and anything visible among what to switch off while locked, in
  case the guidelines required it. They require only the keyboard handling, so drag-to-snap and
  the Window look keep running (nothing can be dragged on the lock screen). Switching them off
  too while locked would be a separate ticket, if the maintainer wants it.
- The extensions.gnome.org review will ask about `unlock-dialog`; `docs/release.md` lists it with
  the reasons.
- The smoke test locks by the session mode change the screen shield makes
  (`Main.sessionMode.pushMode('unlock-dialog')`), since the headless shell has no lock screen. Its
  test helper declares `unlock-dialog` too, so it can still run checks while locked.
