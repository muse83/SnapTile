# SnapTile does not run on the lock screen

Status: accepted (2026-12-14, maintainer decision after the extensions.gnome.org review rejected
1.1.6: "Please remove `session-modes`. It's not suited for this extension."). Replaces ADR 0022.

## Problem

ADR 0022 declared `"session-modes": ["user", "unlock-dialog"]` so that a screen lock (also on
suspend) did not disable SnapTile. The reviewers rejected it for this extension. It also rested on
a reason that ADR 0020 had made mostly void: the window memory saves only when the user changes a
window, so a window the user never touched needs nothing from SnapTile, and what a disable lost
was only short-lived bookkeeping that `enable()` rebuilds from the open windows (a window in a
Tile is recognised again by its frame, `adoptTiled`).

## Decision

- `metadata.json` declares no session modes. GNOME disables SnapTile when the screen locks (and
  on suspend, which locks first) and enables it again on unlocking, as it did up to 1.1.5.
- The code that followed the session mode (the Third shortcuts removed while locked) and the
  comment in `disable()` are gone; `disable()` already removes everything.
- Nothing is stored across the lock: the places on disk are what the memory keeps, and windows
  open after unlocking are watched as any window open at start.

## Do not bring it back

Do not add `session-modes` (not `unlock-dialog`, not any other) to `src/metadata.json`, and do not
write code that keeps SnapTile running or alive across a lock. Reasons:

- The extensions.gnome.org review rejected it for this extension, and a release with it is
  rejected again.
- Nothing needs it: the window memory saves only on user changes (ADR 0020), so a disable loses
  no saved place. At login there are no open windows, so storing state across sessions would
  restore nothing.
- The only things a lock costs are the two limits below, which are rare and cheap.

If a new feature seems to need it, write a new ADR that replaces this one and ask the reviewers
first. `scripts/pack.sh` fails when `metadata.json` holds `session-modes`.

## Consequences

Known limits, accepted:

- A free window that is exactly as large as the work area (its application made it so, or the
  user pulled it so) is taken after unlocking for a window in the whole-screen Tile. It looks the
  same; the user's next change then saves it as that Tile instead of a free place, and dragging
  it out gives it its application's free size. The same happens when SnapTile is enabled with
  such a window open for any other reason.
- A window opened while the screen is locked (for instance by a timer) counts as "already open"
  after unlocking and does not get its remembered place.
- The smoke test locks by `Main.sessionMode.pushMode('unlock-dialog')`; it checks that the
  remembered places stay as they were and that the Third shortcuts work again. It does not check
  the two limits above. Its test helper still declares `unlock-dialog`, so it can run checks
  while locked (it is never uploaded).
- Saving what SnapTile knows about open windows over a lock was considered and dropped: at login
  there are no open windows, and the two limits are rare and cost little.
