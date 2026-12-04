# Window memory per workspace as an option

Status: accepted (2026-12-03 and 2026-12-04, maintainer decisions on the ticket "Window memory
per workspace as an option"). Replaces ADR 0019. Builds on ADR 0020 (saved only on user changes).

## Problem

ADR 0019 remembered one workspace per application and sent its next window there, switching the
view. The maintainer did not want the view to jump. Instead some users want one place per
application everywhere, others a place of its own on every workspace. The review also found that
a window of the application on another workspace was not seen as open (GNOME hides it), so a new
window was taken for the application's first one and got its full placement (Tile, maximised or
exactly the other window's place), also in 1.1.5.

## Decision

- **Saving is always the same.** A place is saved with the workspace the window is on (its
  number, from 0; "all" for a window on all workspaces, which with GNOME's default is every
  window on a monitor other than the primary one). Every application keeps one place per
  workspace: saving on a workspace replaces only the place of that workspace.
- **A setting only chooses what a new window reads** (switch "Remember per workspace" in the
  Extensions manager, off by default):
  - off, "same on all workspaces" (1.1.5 behaviour): the place saved last, whatever workspace it
    was saved on;
  - on, "per workspace": the place saved last on the window's workspace. The place of a window
    on all workspaces counts for every workspace, as that window was on each of them. A new
    window that GNOME opens on all workspaces reads for the workspace the user is on. A
    workspace without a place of the application gets nothing: GNOME places the window as
    without the extension.
  Switching works at once in both directions, nothing has to be learnt again.
- **The view never jumps.** A new window opens on the workspace the user is on.
- **Free size per workspace.** Per workspace the whole place is the workspace's, size included:
  the free size given back when a window leaves a Tile, kept when a window is moved (ADR 0016)
  and the opening size (ADR 0015) are those of the window's workspace.
- **Open windows.** A window of the application counts as open once it was shown and until it
  closes, also on another workspace, where GNOME hides it. Minimised windows still do not count
  (ADR 0011). Per workspace only those
  on the new window's workspace (or on all workspaces) count: a window of the application on
  another workspace does not make the new one a Second window (ADR 0011).
- **GNOME renumbering workspaces is not followed.** When GNOME removes an empty workspace, the
  later ones get a number less; that is no change by the user, so the places stay at their
  numbers until the user changes a window there. Logout, shutdown and restart need no rule of
  their own: closing saves nothing (ADR 0020).

## Considered options

- Keep ADR 0019 (send the window to its workspace). Rejected: the view jumps.
- Save per workspace only when the setting is on. Rejected by the maintainer as needlessly
  complicated: after switching on, nothing would be placed until every window was changed again.
- Per workspace, give a workspace without a place the place of another workspace. Rejected:
  what happened on another workspace does not matter there.
- Follow GNOME's renumbering. Rejected: it is no change by the user.

## Consequences

- Stored data: the entry of an application is still the place saved last, so data of earlier
  versions reads as before. A place without workspace is one of the first workspace (the first
  workspace is not written out), so places from 1.1.5 count as places of the first workspace
  with "per workspace" (maintainer decision, 2026-12-04); a window on all workspaces stores
  `null`. The places of other workspaces are kept beside it, the most recent first. The limit
  of 200 applications is unchanged; an application keeps at most one place per workspace
  number, and places of numbers no longer used are not cleaned up.
- The free size a save keeps (ADR 0016) is the one the setting reads at that moment: a move
  without resizing on workspace 2 while "same on all workspaces" is on stores the size saved
  last on any workspace for workspace 2. Switching to "per workspace" later gives workspace 2
  that size, not the one it had before.
- The opening size (ADR 0015) of a window whose application has a Tile or maximised place
  without a size is added to that place, on the workspace that place belongs to; it does not
  make a place for the window's own workspace.
- Same on all workspaces: a new window opened while the application has a window on another
  workspace is a Second window and opens offset from that window's position, on the workspace
  the user is on.
- After GNOME removed a workspace in between, "per workspace" gives the windows of the later
  workspaces the places of their new numbers until the user changes them there.
