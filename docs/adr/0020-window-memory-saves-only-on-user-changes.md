# Window memory saves only when the user changes a window

Status: accepted (2026-12-04, maintainer decision while settling the workspace setting).
Replaces "When it is saved" and the closing rules of ADR 0007, and the parts of ADR 0015, ADR 0016
and ADR 0019 that rely on saving on close or disable. ADR 0022 (2026-12-05) kept
SnapTile running on a screen lock; ADR 0024 (2026-12-14) took that back, a lock disables it
again and saves nothing. A size change in the second after a resize ends is saved as part of it
(ADR 0023, 2026-12-05). A window already in a GNOME half when SnapTile starts is no longer saved
(2026-12-07, maintainer decision).

## Problem

The window memory saved a window's place when the user ended a move or resize, when the window
closed, and for every open window when the extension was disabled. Two of those are no change
by the user, and both stored wrong places:

- At logout windows close one by one, and GNOME removes each workspace that becomes empty in
  between. A window closing after that saved a workspace number that had shifted, so the next
  session got the places mixed up.
- GNOME disables SnapTile on every screen lock and suspend. Each time every open window saved
  its place, also a second window the user never touched, which then won over the place the
  user had chosen.
- A window opened and closed again without the user doing anything still replaced the
  remembered place.

## Decision

The place of a window is saved only when the user changes the window. At that moment
everything the place needs is fixed: size and position (or the Tile, or maximised), the
monitor and the workspace. Closing it later, or disabling the extension, adds nothing.

User changes that save:

- the end of a move or resize, by mouse or keyboard, including a drop into a Tile and dragging
  a window out of one;
- maximising or un-maximising a window, saved as soon as the window has its new frame;
- a Third shortcut, and a window put into a GNOME half (both go through `snapToTile`, which
  tells the memory through a listener);
- moving a window to another workspace.

No user change, saves nothing: closing a window (also at logout), disabling the extension (also
on lock and suspend), SnapTile turning a window that is in a GNOME half when it starts into its
half Tile, GNOME renumbering its workspaces, an application resizing or maximising
its own window, SnapTile putting a new window in place and the Window margin corrections.

A window counts as changed by the user only once its placement is over (also after the wait for
an application that maximises itself at start), and not while the user holds it (the end of
that grab saves it).

Kept as an exception, an earlier maintainer decision (ADR 0015): the size an application's first
window opens with is still remembered when no size of the application is known, and follows the
application resizing that window. It now stops for good as soon as anything else saved the
application's place: it follows only while the stored place is exactly the one it wrote itself,
so a second window of the same size that the user moved is no longer overwritten with the first
window's position.

## Consequences

- "Closing does not overwrite a later save of another window" and "a window open during a clear
  saves nothing when it closes" are gone: nothing saves on close. After a clear, an open window
  saves again at the user's next change of it, as before.
- A window opened and closed untouched changes nothing remembered. An application the user
  never changes keeps the place it had, or, if it had none, the opening size of ADR 0015.
- Disabling keeps only the user's changes that still wait for Mutter to name the monitors.
- Known limits: Mutter does not say who maximised a window or moved it to another workspace.
  An application that maximises its own window after its placement, and Mutter moving windows
  to another workspace when a monitor goes away (with workspaces on the primary monitor only),
  are taken for the user. A maximise or un-maximise is saved at the
  window's next size change; if the size does not change, the next one (maybe the
  application's) saves it. An application that ignores SnapTile's un-maximise at start never
  ends its placement, so its maximise and workspace changes are not saved (moves and resizes are).
- The free-size rule of ADR 0016 is unchanged: only a free resize by the user replaces it.
