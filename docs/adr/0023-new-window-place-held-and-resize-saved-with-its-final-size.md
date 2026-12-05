# A new window's place is held for 5 seconds, and a resize is saved with the size it ends with

Status: accepted (2026-12-05, maintainer decisions on the ticket "Remembered size holds exactly,
also after a restart", which also covers "GNOME Software reopens smaller than its Tile after a
reboot" and "Brave opens without the Window margin"). Adds to ADR 0007, ADR 0016, ADR 0018 and
ADR 0020.

## Problem

On the maintainer's desktop, windows lost their remembered size mainly after a reboot: an update
terminal in a Tile reopened a little too short, GNOME Software smaller than its Tile, Brave
without the Window margin. Within one session they kept their size.

The ticket listed four candidate causes. Reproduced in the dev stack (GNOME 50.4 and 51.1, before
and after a restart of the shell, with probe windows), with these results:

1. **Confirmed: the place was applied once and never asserted again.** An application that
   changes its window's size on its own right after it showed (as a cold start may do: a
   terminal or a browser restoring its own size, session restore) kept the size it chose. A free
   place 120,90 520x360 ended at 700x500, a left half Tile (634x682) at 500x400. A warm start of
   the same application does not do this, which is why it showed mostly after a reboot.
2. **Confirmed, worse than suspected: a resize let go of right after the last pointer motion was
   not saved, or saved with an earlier size.** The window memory read the frame when the grab
   ended; the application draws the last size only a moment later, and Mutter tells it only
   then. In 5 of 5 tries the stored size was the one from before the resize (or one from the
   middle of it), so the window reopened smaller than the user left it, for example after a
   restart.
3. Not this report: a free resize near the shape of a Tile is not taken as a free resize. Still
   the open point of ADR 0018; none of the reported windows sits near a Tile.
4. Not reproduced: the work area not being final at login (top bar or dock reserved late) would
   place a window too large, which for a free window is the missing margin seen with Brave. But
   a free window is pulled in by the margin whenever the work areas change (ADR 0018), so it
   gets its margin once the dock is there; a tiled one keeps the Tile it got. The dev stack has no
   dock that comes up late, so this stays unconfirmed.

Applications that take sizes only in steps (terminals on their character grid) end up slightly
smaller than their Tile or place, up to just under one step. A GTK 3 probe with steps of 9x17
pixels got 515x356 for a free place of 520x360 and 632x679 for a left half Tile of 634x682, the
same before and after a restart of the shell. This is the existing rule of ADR 0017.

## Decision

- **A new window's place is held for 5 seconds** (maintainer decision). After the window memory
  put a new window at its remembered place, free or in a Tile, the application's answer to that
  request is taken as it is (also one on a character grid). A change the application makes on
  its own after that answer, within 5 seconds of the request, is put back: the free window to its
  place (pulled in by the margin), the tiled one into its Tile. At most 3 times; then SnapTile
  gives up, so an application that always takes its own size again is not resized back and
  forth for ever. The hold ends at once when the user takes hold of the window, or when the
  window is maximised, made full screen or tiled. 5 seconds is long enough for a slow cold start
  after login and short enough that an application resizing its window on purpose later keeps
  the size it chose.
- What counts as the application's answer: the first change after SnapTile's request, whatever
  it is; after a put back also the earlier answer or the frame asked for. Any other change within
  the hold is the application's own.
- **Only new windows placed by the window memory are held** (maintainer decision). A window
  dragged into a Tile or put there with a shortcut is not; that would be a ticket of its own.
- **Steps are rounded down as before** (maintainer decision): a window on a character grid stays
  inside its Tile and keeps the margin, and may be up to just under one step short.
- **A resize is saved with the size the window ends with.** The end of a resize saves the window
  as before, and each size change in the following second saves it again (the application's
  answer to the end of the resize). A later change is not the user's and saves nothing, as
  ADR 0020 says.
- The decision what to put back lives in `placementHold.js` and is unit tested. `FreeMargin`
  holds a free place, `DragSnap` a Tile (`snapWindow(..., {hold: true})`), both from an idle
  callback; neither uses a timer: the time is read when a change comes.

## Consequences

- A remembered window reopens with its remembered size and place after a restart, also when its
  application resizes it after it showed; proven by smoke checks on GNOME 50 and 51 that remember
  the places before a restart of the shell and reopen them after it.
- An application that changes its new window's size on purpose within the first 5 seconds (rare)
  has it undone, up to 3 times.
- In a Tile, hanging a window that is too big at the Tile's corner (ADR 0017) now runs from an
  idle callback after the size change, not inside it, and also after a change of place. A held
  window that has not fitted into its Tile yet (its own minimum size) is left to the hanging and
  not put back: the hanging moves it before it answers, and putting it back would undo the
  hanging. One that fitted and grew later is put back.
- The smoke test's `place_window` stands for a change that is neither the user's nor the
  application's, so it ends the hold of the window first.
- The smoke test now closes the overview a freshly started shell begins in before the last
  section; every wait for a shown window there used to run out after 8 seconds.
- Known limits: an application that sets its own size before it answers SnapTile's request has
  that size taken as its answer and keeps it. One that maximises itself after its placement ends
  the hold and is saved as maximised by the user (ADR 0020, unchanged).
- The save in the second after a resize also catches the Window margin pulling the window in
  right after it was let go, so the size stored is the pulled-in one (the one it reopens with
  anyway). The connection that waits for it is removed at the first size change after that
  second, at the next grab, or when the window closes or SnapTile is disabled.
- Not settled here, for the maintainer's real desktop: whether Brave, GNOME Software and the
  update terminal behave like the probes. If one still loses its size, the stored places
  (`gsettings ... get org.gnome.shell.extensions.snaptile places`) and the window's actual frame
  are needed.
