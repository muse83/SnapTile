// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 muse83

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {afterChange, awaitAnswer, holdPlace, sameRect} from './placementHold.js';
import {anchoredOrigin, decideTile, insetRect, tileOfFrame, tileRect} from './tileDecision.js';
import {TilePreview} from './tilePreview.js';

// How often the pointer is read during a drag. The shell offers no pointer signal while
// Mutter holds the window grab, so it is polled (see docs/research/edge-tiling-feasibility.md).
const POLL_INTERVAL_MS = 30;

/**
 * Drag a window to an Edge zone, see the Tile preview, release to snap. Dragging a tiled
 * window out gives it back the size it had before. It records every tiled window (Tile and
 * size from before) in the TiledWindows it is given, which the extension owns and clears.
 * Everything it creates itself (signals, timer, preview) is removed by destroy().
 *
 * The window memory puts a reopened window into its Tile through snapWindow(), the same path a
 * drop takes, but with the earlier size it remembered (or none) instead of the current one, and
 * has the Tile held for a short time against the application changing the window (ADR 0023).
 * It also tells, through setDefaultSizeSource(), the free size an application is known to have
 * (ADR 0015): a window that leaves a Tile without a size of its own gets that one. It answers,
 * through wasInFullTileAtGrab(), whether a window the user took hold of sat in the whole-screen
 * Tile, which its record no longer says then (ADR 0016). And it tells,
 * through setSnapListener(), when snapToTile() put a window into a Tile on the user's doing (a
 * Third shortcut, a GNOME half), so the memory saves it at once (ADR 0020).
 */
export class DragSnap {
    constructor(monitorSizes, tiledWindows) {
        this._tiledWindows = tiledWindows;
        this._monitorSizes = monitorSizes;
        this._preview = new TilePreview();
        // window id -> {window, unmanagedId, changedIds, idleId, hold}: changedIds and idleId follow
        // the window's frame while it is tiled, hold is the Tile's frame while it is held.
        this._tracked = new Map();
        this._drag = null; // {window, state, sourceId} while a move is running
        // window -> the frame it had when the user last took hold of it in the whole-screen Tile
        this._grabbedInFullTile = new WeakMap();
        this._signals = [];
        this._defaultSizeOf = () => null;
        this._snapListener = () => {};
        this._unmaximizing = null; // the window snapWindow() is un-maximising right now
    }

    /**
     * Whether it is SnapTile that is un-maximising the window right now, to put it into a Tile:
     * the window's flags change, but that is not the user un-maximising it.
     */
    isUnmaximizing(window) {
        return this._unmaximizing === window;
    }

    /**
     * Whether the window was in the whole-screen Tile when the user last took hold of it: it had
     * that record, or its frame has not changed since a grab at which it had it (the user let go
     * without resizing, or cancelled with Escape). Ask during or after that grab: this class
     * handles its start first (it is enabled first). A record can outlive the Tile (a window
     * maximised and then dragged off), so the caller must also see that the frame is the Tile's.
     */
    wasInFullTileAtGrab(window) {
        return this._grabbedInFullTile.has(window);
    }

    /**
     * Sets what is called with the window each time snapToTile() has put it into a Tile on the
     * user's doing; null for nothing.
     */
    setSnapListener(listener) {
        this._snapListener = listener ?? (() => {});
    }

    /**
     * Sets where the free size of a window's application is asked: a function from a window to
     * {width, height}, or null if none is known. Without one (or after setting null) no window
     * has a free size but its own.
     */
    setDefaultSizeSource(source) {
        this._defaultSizeOf = source ?? (() => null);
    }

    /** Call from the extension's enable(). */
    enable() {
        this._signals.push(
            [global.display, global.display.connect('grab-op-begin',
                (display, window, op) => this._onGrabBegin(window, op))],
            [global.display, global.display.connect('grab-op-end',
                (display, window, op) => this._onGrabEnd(window, op))]);
    }

    /** Call from the extension's disable(). Also ends a drag that is still running. */
    destroy() {
        for (const [object, id] of this._signals)
            object.disconnect(id);
        this._signals = [];

        this._stopPolling();
        this._preview.destroy();
        for (const entry of this._tracked.values()) {
            this._stopFollowingFrame(entry);
            entry.window.disconnect(entry.unmanagedId);
        }
        this._tracked.clear();
    }

    _onGrabBegin(window, op) {
        if (!window)
            return;
        this._noteFullTileAtGrab(window); // before the record is dropped below
        if (op !== Meta.GrabOp.MOVING) {
            // Resized or moved by keyboard: the window no longer sits in its Tile.
            this._untrack(window);
            return;
        }
        if (!isTileable(window))
            return;

        this._drag = {window, state: null, sourceId: 0, tiled: null};
        this._restoreSize(window);
        this._drag.sourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL_MS, () => {
            this._update();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _noteFullTileAtGrab(window) {
        const frame = plainRect(window.get_frame_rect());
        const before = this._grabbedInFullTile.get(window);
        if (this._tiledWindows.get(window.get_id())?.tile === 'full' || (before && sameRect(before, frame)))
            this._grabbedInFullTile.set(window, frame);
        else
            this._grabbedInFullTile.delete(window);
    }

    _onGrabEnd(window, op) {
        if (op !== Meta.GrabOp.MOVING || this._drag?.window !== window)
            return;

        // Escape cancels the drag: Mutter puts the window back and ends the grab while the
        // button is still held. Only a release counts as a drop.
        const [, , modifiers] = global.get_pointer();
        const cancelled = (modifiers & Clutter.ModifierType.BUTTON1_MASK) !== 0;
        const result = cancelled ? null : this._decide();
        const {tiled} = this._drag;
        this._stopPolling();
        this._preview.hide();

        if (result)
            this._snap(window, result, tiled);
        else if (cancelled && tiled)
            this.snapWindow(window, {
                rect: tiled.frame, workArea: this._workAreaOf(window), tile: tiled.tile,
                monitor: window.get_monitor(),
            }, tiled.sizeBefore);
    }

    _update() {
        const result = this._decide();
        if (result)
            this._preview.show(this._drag.window, result.visible, result.look.radius);
        else
            this._preview.hide();
    }

    /** The Tile under the pointer right now, remembering the thirds state for the next call. */
    _decide() {
        const [x, y] = global.get_pointer();
        const monitors = Main.layoutManager.monitors.map((monitor, index) => ({
            x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height,
            ...this._monitorSizes.get(index),
            workArea: plainRect(Main.layoutManager.getWorkAreaForMonitor(index)),
        }));
        const result = decideTile({pointer: {x, y}, monitors, state: this._drag.state});
        this._drag.state = result?.state ?? null;
        return result;
    }

    /**
     * A drop. A window that was free before the drag has its size now as the size to give back
     * when it is dragged out. One that came out of a Tile had its earlier size given back at the
     * start of the drag, or has none: its size now is that of the Tile (or whatever the
     * application made of it) and must not become the size before tiling (ADR 0015).
     */
    _snap(window, result, tiled) {
        const frame = window.get_frame_rect();
        this.snapWindow(window, result, tiled ? tiled.sizeBefore : {width: frame.width, height: frame.height});
    }

    /**
     * Puts a window into a Tile and records it as tiled. The window gets the Tile pulled in by
     * the Window margin of its monitor as its frame, so the margin is real empty space around
     * it and the application lays its content out inside the visible window.
     * @param {{rect, workArea, tile, monitor}} result the Tile, its rectangle, the work area it
     *   is in and the index of the monitor
     * @param {?{width: number, height: number}} sizeBefore the size to give back when the
     *   window is dragged out of the Tile; null if the window has none of its own, it then gets
     *   the free size its application is known to have, and if there is none it keeps its own
     * @param {boolean} [options.hold] whether to put the window back into the Tile when its
     *   application changes it on its own shortly after (placementHold.js), for a new window
     */
    snapWindow(window, {rect, workArea, tile, monitor}, sizeBefore, {hold = false} = {}) {
        this._tiledWindows.tile(window.get_id(), tile, sizeBefore ?? this._defaultSizeOf(window), rect);
        const entry = this._track(window);

        const {margin} = this._monitorSizes.lookOf(monitor);
        const frame = insetRect(rect, margin);
        const room = insetRect(workArea, margin);
        this._stopFollowingFrame(entry);
        if (isMaximizedOrHalf(window)) {
            this._unmaximizing = window;
            try {
                window.unmaximize(); // the flags are notified before it returns
            } finally {
                this._unmaximizing = null;
            }
        }
        entry.hold = hold ? holdPlace(frame, plainRect(window.get_frame_rect()), nowMs()) : null;
        window.move_resize_frame(true, frame.x, frame.y, frame.width, frame.height);
        // A window with a minimum size larger than the Tile ends up bigger than asked for,
        // and Mutter then leaves it where the drag put it. So hang a window that is too big
        // on the top left corner of its frame (the Tile itself stays as it is), inside the
        // work area pulled in by the margin: right away, when the size is already final, and
        // again whenever the size changes, until it is dragged out or the extension is
        // disabled. No guess about how long that takes.
        const fits = current => current.width <= frame.width && current.height <= frame.height;
        const anchor = () => {
            if (isMaximizedOrHalf(window) || window.is_fullscreen())
                return;
            const current = window.get_frame_rect();
            if (fits(current))
                return;
            const origin = anchoredOrigin(frame, current, room);
            if (origin.x !== current.x || origin.y !== current.y) {
                window.move_frame(true, origin.x, origin.y);
                if (entry.hold)
                    entry.hold = awaitAnswer(entry.hold); // SnapTile's own request, not the application's
            }
        };
        // A held window whose application changed it on its own is put back into the Tile first;
        // otherwise (and once the hold is over) only one that is too big is hung at the corner.
        // A window that has not fitted into the Tile yet is left to the hanging: its own minimum
        // size keeps it bigger, and the hanging moves it before it answers. One that did fit and
        // grew later is put back. Not inside Mutter's own handling of the change, and once for a
        // size and place change.
        const afterFrameChange = () => {
            entry.idleId = 0;
            if (entry.hold && (isMaximizedOrHalf(window) || window.is_fullscreen()))
                entry.hold = null;
            if (entry.hold && (fits(window.get_frame_rect()) || (entry.hold.answer && fits(entry.hold.answer)))) {
                const result = afterChange(entry.hold, plainRect(window.get_frame_rect()), nowMs());
                entry.hold = result.hold;
                if (result.putBack) {
                    window.move_resize_frame(true, frame.x, frame.y, frame.width, frame.height);
                    return GLib.SOURCE_REMOVE;
                }
            }
            anchor();
            return GLib.SOURCE_REMOVE;
        };
        const changed = () => {
            if (!entry.idleId)
                entry.idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, afterFrameChange);
        };
        entry.changedIds = [window.connect('size-changed', changed), window.connect('position-changed', changed)];
        anchor();
    }

    /**
     * Puts a window into the named Tile on the monitor it is on, as a keyboard shortcut does.
     * Does nothing for a window that cannot be tiled. A maximised window has no free size to
     * give back (its frame is the whole screen), and an already tiled one is as big as its Tile
     * (it keeps the size from before its first tiling): neither takes its size now.
     * @param {boolean} [options.byUser] whether the user asked for it just now; only then is the
     *   snap listener told
     */
    snapToTile(window, tile, {byUser = true} = {}) {
        if (!isTileable(window, {allowMaximized: true}))
            return;
        const workArea = this._workAreaOf(window);
        const frame = window.get_frame_rect();
        const tiled = this._tiledWindows.get(window.get_id());
        const sizeBefore = isMaximizedOrHalf(window) || tiled ? null : {width: frame.width, height: frame.height};
        this.snapWindow(window, {
            rect: tileRect(tile, workArea), workArea, tile, monitor: window.get_monitor(),
        }, sizeBefore);
        if (byUser)
            this._snapListener(window);
    }

    /**
     * Records a window that is open when SnapTile starts and sits in a Tile as tiled in that
     * Tile, without moving it: tiling done before the start (or by an earlier run) leaves no
     * record, and without one the window would keep its Tile's size when dragged out. Does
     * nothing for a window that cannot be tiled, sits in no Tile or is recorded already.
     * @param {?{width: number, height: number}} sizeBefore the free size of its application, if known
     */
    adoptTiled(window, sizeBefore) {
        if (!isTileable(window) || window.get_monitor() < 0 || this._tiledWindows.get(window.get_id()))
            return;
        const workArea = this._workAreaOf(window);
        const tile = tileOfFrame(window.get_frame_rect(), workArea,
            this._monitorSizes.lookOf(window.get_monitor()).margin);
        if (!tile)
            return;
        this._tiledWindows.tile(window.get_id(), tile, sizeBefore, tileRect(tile, workArea));
        this._track(window);
    }

    _workAreaOf(window) {
        return plainRect(Main.layoutManager.getWorkAreaForMonitor(window.get_monitor()));
    }

    _stopFollowingFrame(entry) {
        entry.changedIds.forEach(id => entry.window.disconnect(id));
        entry.changedIds = [];
        if (entry.idleId) {
            GLib.source_remove(entry.idleId);
            entry.idleId = 0;
        }
        entry.hold = null;
    }

    /** Gives a tiled window its earlier size back when it is dragged out of the Tile. */
    _restoreSize(window) {
        const record = this._tiledWindows.get(window.get_id());
        // A tiled window without a size of its own gets the free size of its application, if known.
        const size = this._untrack(window) ?? (record ? this._defaultSizeOf(window) : null);
        // What Escape needs to put the window back into its Tile, also if it has no earlier size.
        if (record)
            this._drag.tiled = {frame: record.frame, tile: record.tile, sizeBefore: size};
        if (!size)
            return;

        // Keep the pointer at the same relative place along the window, so it stays in hand.
        const [pointerX] = global.get_pointer();
        const frame = window.get_frame_rect();
        const x = Math.round(pointerX - size.width * (pointerX - frame.x) / frame.width);
        window.move_resize_frame(true, x, frame.y, size.width, size.height);
    }

    _track(window) {
        const id = window.get_id();
        if (!this._tracked.has(id)) {
            const unmanagedId = window.connect('unmanaged', () => this._untrack(window));
            this._tracked.set(id, {window, unmanagedId, changedIds: [], idleId: 0, hold: null});
        }
        return this._tracked.get(id);
    }

    /** Stops tracking a window and returns the size it had before tiling, if any. */
    _untrack(window) {
        const id = window.get_id();
        const entry = this._tracked.get(id);
        if (entry) {
            this._stopFollowingFrame(entry);
            window.disconnect(entry.unmanagedId);
            this._tracked.delete(id);
        }
        return this._tiledWindows.release(id);
    }

    _stopPolling() {
        if (this._drag?.sourceId)
            GLib.source_remove(this._drag.sourceId);
        this._drag = null;
    }
}

// Maximised, or put into one of GNOME's own halves, which Mutter sees as maximised in one
// direction only.
function isMaximizedOrHalf(window) {
    return window.is_maximized() || window.maximized_horizontally || window.maximized_vertically;
}

// Such a window reports that it cannot be resized (ADR 0009), so it only counts when asked to
// (a keyboard shortcut tiles it; a drag or the start of the extension must not).
function isTileable(window, {allowMaximized = false} = {}) {
    return window.get_window_type() === Meta.WindowType.NORMAL &&
        window.allows_move() && (window.allows_resize() || (allowMaximized && isMaximizedOrHalf(window))) &&
        !window.is_fullscreen();
}

function plainRect({x, y, width, height}) {
    return {x, y, width, height};
}

function nowMs() {
    return GLib.get_monotonic_time() / 1000;
}
