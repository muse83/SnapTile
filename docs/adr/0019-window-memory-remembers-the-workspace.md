# Window memory remembers the workspace and shows it when the window opens

Status: superseded by ADR 0021 (never released): a window is no longer sent to its workspace,
the view never jumps; the workspace only chooses the place with the setting "per workspace".
Was accepted 2026-11-28 (maintainer decision), adding to ADR 0007 and ADR 0012.

## Problem

On the maintainer's desktop the window memory "did nothing" on workspaces 2 and later. Size,
position and Tile were put back on every workspace (reproduced in the dev stack), but the
workspace itself was never remembered: an application closed on workspace 3 opened again on
whatever workspace was shown, and after a restart that is workspace 1. For everything kept on
workspaces 2 and later the window memory therefore seemed not to work at all.

## Decision

- The Remembered place also holds the workspace the window was on (its number, from 0). A
  window on all workspaces stores none; a save that does not know it (the opening size of a new
  window followed before it was placed) keeps the one stored before.
- The first window of an application opens on its remembered workspace, at its remembered
  place, and that workspace is shown, so the user sees the window they just opened.
- A workspace that is not there is replaced by the last one there is. With GNOME's dynamic
  workspaces (the default) that is the empty workspace GNOME keeps at the end, so after a
  restart the window still opens on a workspace of its own instead of on top of workspace 1.
  The exact number is not recreated: GNOME removes empty workspaces in between.
- Only the application's first window is sent there. If any other window of the application is
  open, also on another workspace or minimised (GNOME hides those, so ADR 0011 does not see them as
  open), the new window stays on the workspace the user opened it on, and the view stays too.
- A window on all workspaces remembers none. With GNOME's default that is every window on a
  monitor other than the primary one.

## Consequences

- Places stored by earlier versions have no workspace and open where the user is, as before,
  until the window is saved once.
- Opening an application whose window lives on another workspace switches the view there. This
  is what the maintainer asked for ("the window memory must also remember the workspace").
- The smoke test sets fixed workspaces at its start (the dev containers keep settings between
  runs) and turns on dynamic ones, as GNOME's default and the maintainer's desktop have, only for
  the workspace checks; the rest of the run was made with fixed workspaces.
- Open: an application that starts on its own at login and has a remembered workspace pulls the
  view to that workspace. With several monitors the window is put on its workspace before it is
  moved to its monitor, so a window that first shows on a secondary monitor (on all workspaces)
  is not moved to a workspace. Both wait for a case seen on a real desktop.
