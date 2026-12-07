# SnapTile

SnapTile is a GNOME Shell extension for arranging windows on screen, modelled on the
macOS app Magnet.

## Language

**SnapTile**:
The GNOME Shell extension this project builds; it snaps windows to fixed screen areas.
_Avoid_: Gtile (name already taken by another GNOME extension)

**Window memory**:
Remembering where the user last put an application's window so a new window reappears the
same way: size and position, or the Tile, or maximised. A place is always saved with its
workspace, one per application and workspace. A setting chooses which one a new window gets:
the one saved last on any workspace ("same on all workspaces", the default), or the one of its
own workspace ("per workspace"; a workspace without one gets nothing). A window always opens on
the workspace the user is on (ADR 0021). Saved only when the user changes a
window (moves, resizes, tiles, maximises it or moves it to another workspace), never when it
closes or SnapTile is switched off (ADR 0020). A new window's place is held for 5 seconds
against its application changing it on its own (ADR 0023). Has a switch and a clear button in the
Extensions manager. Dialogs are never part of it.

**Free size**:
The size an application's window has when it is in no Tile and not maximised. Starts as the
size its first window opens with and is replaced only when the user resizes a free window (see
ADR 0016). Kept per application (per application and workspace with the setting "per workspace") and given back to a window that leaves a Tile. Never taken from
the size of a Tile.
_Avoid_: Default size, normal size, minimum size

**Second window**:
A new window of an application that already has an open window. Per workspace only windows on
the same workspace count. It does not use the Remembered
place's position: it opens free (never in a Tile, never maximised) with the remembered free size,
about 1 cm right and down from the most recently used open window.

**Remembered place**:
What Window memory keeps for one application on one workspace: size and position of a free
window, or the Tile and the size from before tiling for a tiled one, or the maximised flag, plus
the monitor and the workspace number ("all" for a window on all workspaces, which counts on
every workspace). Numbers are not changed when GNOME removes a workspace (ADR 0021).
_Avoid_: Layout, profile

**Tile**:
One of the 14 fixed screen areas a window can be snapped to: four quarters, four halves
(top, bottom, left, right), three thirds, two two-thirds, and the whole screen.
_Avoid_: Zone, slot, region (those mean the trigger areas, see Edge zone)

**Tile preview**:
The translucent frame shown while a window is dragged, marking the Tile it will snap to on
release. Looks the same as GNOME's own preview.

**Edge zone**:
An area at the screen edge or corner of one monitor that selects a Tile while the pointer is
in it during a window drag. Each monitor has its own Edge zones.
All Edge zones reach 1 cm in from the screen edge.
Every monitor has all its Edge zones on its own, whether there is one or five, also on
edges that border another monitor.
_Avoid_: Hot corner (a different GNOME feature)

**Window look**:
How SnapTile makes every window appear, tiled or floating: all four corners rounded to the
same radius (2 mm), no shadow, and a margin (0.83 mm) around it. The corners and the missing
shadow are purely visual. Floating windows can still overlap each other or sit partly off the
screen; they keep the margin only to the screen edges (ADR 0018).
Applies to every application window and dialog. Not to menus, tooltips or the
GNOME interface, and not to full-screen windows (those that also hide the dock and top bar).

**Window margin**:
The 0.83 mm of empty space around a window, part of the Window look. It is real: a tiled
window is made smaller than its Tile by the margin on every side, so the application lays its
content out inside the visible window and nothing is hidden. Two tiled windows next to each
other are therefore 1.66 mm apart. A floating window keeps it to every edge of the screen, top
bar and dock it is inside of (ADR 0018), but not to other floating windows. Maximised windows
have none.

**Merged thirds**:
Two neighbouring thirds combined into one two-thirds Tile by dragging the pointer along the
bottom edge from one third into the next. Always exactly two thirds: the one the pointer
came from and the one it is in now.

**Third shortcuts**:
The keyboard shortcuts Ctrl+Left, Ctrl+Down and Ctrl+Right, which snap the focused window into
the left, middle or right third of its monitor. On by default, with a switch in the Extensions
manager.

**GNOME half**:
The left or right half of the screen that a window gets from GNOME's own shortcuts Super+Left
and Super+Right (Mutter sees it as maximised in one direction only). SnapTile turns such a
window at once into its own left or right half Tile, so it gets the Window margin and the
Window memory like any tiled window (ADR 0017). One that is in a half already when SnapTile
starts becomes the Tile too, but is not saved. Maximised windows stay as they are, without
margin.
_Avoid_: Tile (reserved for SnapTile's 14 areas) for the state GNOME puts the window in

**GNOME edge tiling**:
GNOME's built-in snapping of a dragged window to the left half, right half or whole screen.
SnapTile replaces it; it must be switched off in the GNOME settings while SnapTile is used.
