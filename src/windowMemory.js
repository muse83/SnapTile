// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 muse83

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {tileOfFrame} from './tileDecision.js';
import {appKeyOf, freeSizeFor, parsePlaces, placementFor, placementForSecondWindow, rememberInitialSize, rememberWindow, serialisePlaces} from './rememberedPlaces.js';

// The application of the Extensions manager; its windows include the preferences window of this
// extension, which runs in another process and must stay open while it closes the others.
const EXTENSIONS_APP_ID = 'org.gnome.Shell.Extensions';

// Every grab that resizes a window, by mouse or keyboard (GNOME 50 and 51 name them alike).
const RESIZE_OPS = new Set(Object.entries(Meta.GrabOp)
    .filter(([name]) => name.includes('RESIZING')).map(([, op]) => op));

// How long after the end of a resize a size change of the window is taken as the application's
// answer to it, in milliseconds (ADR 0023). A user who lets go right after the last pointer motion
// ends the resize before the application has drawn the new size, so Mutter tells it only then.
const RESIZE_ANSWER_MS = 1000;

/**
 * Window memory (ADR 0007, ADR 0009, ADR 0010, ADR 0011, ADR 0012, ADR 0015, ADR 0016, ADR 0020,
 * ADR 0021):
 * remembers the place of an application's window each time the user changes the window (ends a
 * move or resize, maximises or un-maximises it, snaps it with a Third shortcut or into a GNOME
 * half, moves it to another workspace), never when it closes or the extension is disabled, and
 * puts the next new window of that application there: the size and position of a free window,
 * the Tile of a tiled one (through the drag's own snap path), or maximised. A new window of an
 * application that already has an open window is never put into a Tile or maximised: it opens
 * free and offset from the open window (placementForSecondWindow). The decisions live
 * in rememberedPlaces.js; this class connects them to the windows and to the settings. It
 * creates only signal connections, which destroy() removes; there is no timer.
 *
 * A place is always saved with the workspace the window is on; the switch "per-workspace" only
 * chooses which place a new window reads: the one saved last, or the one of its workspace (ADR
 * 0021). A window always opens on the workspace the user is on.
 *
 * The switch "enabled" in the settings turns remembering and placing off without touching what
 * is stored. The preferences window clears the memory by resetting "places"; the copy kept
 * here follows every change of the stored text, so a clear reaches windows that are open now.
 *
 * A place is remembered with the monitor the window was on (by id, see MonitorSizes) and, for a
 * free window, its position relative to that monitor (ADR 0012). While Mutter has not told the
 * monitors' names (after the start, after the monitors changed) a save waits for the answer, so
 * the monitor it stores is the right one; what is still waiting when the extension is disabled
 * is saved without names, which keeps the monitor remembered before (rememberWindow).
 */
export class WindowMemory {
    /**
     * @param settings the extension's Gio.Settings
     * @param tiledWindows the shared TiledWindows
     * @param dragSnap the DragSnap, whose snap path puts a reopened window into its Tile
     * @param monitorSizes the MonitorSizes, to turn 1 cm into pixels for a second window and to
     *   tell the monitors apart
     * @param freeMargin the FreeMargin, which puts a free window at its place inside the margin
     */
    constructor(settings, tiledWindows, dragSnap, monitorSizes, freeMargin) {
        this._settings = settings;
        this._freeMargin = freeMargin;
        this._monitorSizes = monitorSizes;
        this._tiledWindows = tiledWindows;
        this._dragSnap = dragSnap;
        this._places = {};
        this._signals = [];
        // Every window watched until it closes: {ids, arriving, settled, unmaximizedId,
        // resizedId, openingSizeId, openingSize, openingEntry, grab, answerId}. ids are the window's own
        // connections for its whole life; arriving marks a window created since enable that is
        // not placed yet, settled one whose placement is over, so a change of it is the user's
        // (ADR 0020); unmaximizedId is the wait for a window that maximised itself to say it has
        // its free size back; resizedId the wait for a window the user maximised or un-maximised
        // to have its new frame, to save it then; openingSizeId is the connection that follows an
        // application resizing its new window, openingSize the size and openingEntry the place it
        // last stored (see _rememberOpeningSize); grab is what the window was when the user took
        // hold of it, {free, size, op}, to tell a free resize (the only thing that replaces the
        // application's free size, ADR 0016) from a move or a resize out of a Tile; answerId the
        // wait for the size the application draws after a resize ended (ADR 0023).
        this._windows = new Map();
        // Saves that wait for the monitors' names, in order: functions that store the place.
        this._waiting = [];
    }

    /** Call from the extension's enable(). Windows that are open now are never moved. */
    enable() {
        this._places = parsePlaces(this._settings.get_string('places'));

        this._dragSnap.setDefaultSizeSource(window => this._defaultSizeOf(window));
        this._dragSnap.setSnapListener(window => this._saveChange(window));
        for (const actor of global.get_window_actors()) {
            this._watch(actor.meta_window, false);
            this._adoptIfTiled(actor.meta_window);
        }

        this._monitorSizes.whenSettled(() => this._runWaiting());

        // A request made while the extension was off is stale now and must not close anything.
        if (this._settings.get_boolean('close-all-windows'))
            this._settings.set_boolean('close-all-windows', false);

        this._signals.push(
            [this._settings, this._settings.connect('changed::places',
                () => this._followStoredPlaces())],
            [this._settings, this._settings.connect('changed::close-all-windows',
                () => this._closeAllWindows())],
            [global.display, global.display.connect('window-created',
                (display, window) => this._watch(window, true))],
            [global.display, global.display.connect('grab-op-begin',
                (display, window, op) => this._onGrabBegin(window, op))],
            [global.display, global.display.connect('grab-op-end',
                (display, window, op) => this._saveAfterGrab(window, op))],
            [global.window_manager, global.window_manager.connect('map',
                (manager, actor) => this._place(actor.meta_window))]);
    }

    /**
     * Call from the extension's disable(). Saves nothing of the open windows (disabling is no
     * change by the user, ADR 0020), only the user's changes that still wait for the monitors.
     */
    destroy() {
        this._dragSnap.setDefaultSizeSource(null);
        this._dragSnap.setSnapListener(null);
        try {
            this._runWaiting();
            Gio.Settings.sync(); // the session may end right after disable, so write it out now
        } finally {
            this._waiting = [];
            for (const [object, id] of this._signals)
                object.disconnect(id);
            this._signals = [];
            for (const window of this._windows.keys())
                this._unwatch(window);
            this._windows.clear();
        }
    }

    /**
     * The free size the window's application is known to have, to give it back when it leaves a
     * Tile (ADR 0015), or null: none known, the window is left alone, or the memory is switched off.
     */
    _defaultSizeOf(window) {
        const key = this._isMemoryOn() ? appKeyOf(factsOf(window)) : null;
        return key === null ? null : freeSizeFor(this._places, key, this._readFor(window));
    }

    /**
     * A window that is open when the extension starts and sits in a Tile was tiled before (by
     * an earlier run): it is recorded as tiled again, with its application's free size, so
     * dragging it out gives that size back and saving it keeps its Tile (ADR 0015).
     */
    _adoptIfTiled(window) {
        if (this._isMemoryOn() && appKeyOf(factsOf(window)) !== null)
            this._dragSnap.adoptTiled(window, this._defaultSizeOf(window));
    }

    /** The switch of the preferences window: whether windows are remembered and placed. */
    _isMemoryOn() {
        return this._settings.get_boolean('enabled');
    }

    /** The switch "per workspace" of the preferences window (ADR 0021). */
    _isPerWorkspace() {
        return this._settings.get_boolean('per-workspace');
    }

    /**
     * The workspace whose place the window reads (rememberedPlaces.js): per workspace the one it
     * is on, for a window on all workspaces the one the user is on (Mutter names that one); else
     * none, so the place saved last counts.
     */
    _readFor(window) {
        return this._isPerWorkspace() ? window.get_workspace()?.index() ?? 0 : undefined;
    }

    /**
     * The stored text changed. Our own writes arrive here too and are told apart by being the
     * text we hold; anything else (the clear button, a hand edit) replaces what we hold.
     */
    _followStoredPlaces() {
        const text = this._settings.get_string('places');
        if (text === serialisePlaces(this._places))
            return;
        this._places = parsePlaces(text);
        this._waiting = []; // they would bring back what was cleared or replaced
        if (Object.keys(this._places).length === 0)
            this._stopFollowingOpeningSizes(); // cleared: the open windows must not fill it again
    }

    /**
     * The memory was cleared: no open window stores its opening size any more. Nothing else
     * of an open window is saved until the user changes it (ADR 0020).
     */
    _stopFollowingOpeningSizes() {
        for (const window of this._windows.keys())
            this._stopFollowingOpeningSize(window);
    }

    /**
     * The preferences window asks to clear the memory and close every window (it clears the
     * stored places itself). The windows are asked to close the way their close button does, so
     * an application may still ask about unsaved work or refuse; one that stays open saves
     * nothing until the user changes it. The preferences window of another process stays.
     */
    _closeAllWindows() {
        if (!this._settings.get_boolean('close-all-windows'))
            return;
        this._settings.set_boolean('close-all-windows', false);
        this._stopFollowingOpeningSizes();
        for (const actor of global.get_window_actors()) {
            const window = actor.meta_window;
            if (window.get_window_type() === Meta.WindowType.NORMAL &&
                window.get_gtk_application_id() !== EXTENSIONS_APP_ID)
                window.delete(global.get_current_time());
        }
    }

    _watch(window, arriving) {
        if (this._windows.has(window))
            return;
        const ids = [
            // Closing saves nothing (ADR 0020): the window is going away, its connections with it.
            window.connect('unmanaging', () => {
                this._unwatch(window);
                this._windows.delete(window);
            }),
            window.connect('notify::maximized-horizontally', () => this._onMaximizedChanged(window)),
            window.connect('notify::maximized-vertically', () => this._onMaximizedChanged(window)),
            window.connect('workspace-changed', () => {
                if (this._isUserChange(window))
                    this._saveChange(window);
            }),
        ];
        this._windows.set(window, {ids, arriving, settled: !arriving, unmaximizedId: 0, resizedId: 0,
            openingSizeId: 0, openingSize: null, openingEntry: null, grab: null, answerId: 0});
    }

    /** Removes every connection this class made to the window. */
    _unwatch(window) {
        const entry = this._windows.get(window);
        entry.ids.forEach(id => window.disconnect(id));
        entry.ids = [];
        if (entry.unmaximizedId)
            window.disconnect(entry.unmaximizedId);
        entry.unmaximizedId = 0;
        this._stopWaitingForNewFrame(window);
        this._stopFollowingOpeningSize(window);
        this._stopWaitingForResizeAnswer(window);
    }

    /**
     * Whether a change of the window now is the user's (ADR 0020): its placement is over and the
     * user is not holding it (the end of a move or resize saves it anyway).
     */
    _isUserChange(window) {
        const entry = this._windows.get(window);
        return entry !== undefined && entry.settled && entry.grab === null;
    }

    /**
     * The window was maximised or un-maximised. By the user, once its placement is over: it is
     * saved as soon as it has its new frame (Mutter changes the flags first). A GNOME half
     * (maximised in one direction only) is left to GnomeHalves, which makes it a Tile and so
     * saves it through the snap listener. SnapTile's own un-maximising on the way into a Tile is
     * not the user's: whoever asked for the Tile saves it.
     */
    _onMaximizedChanged(window) {
        if (!this._isUserChange(window) || this._windows.get(window).resizedId ||
            this._dragSnap.isUnmaximizing(window))
            return;
        if (!window.is_maximized() && (window.maximized_horizontally || window.maximized_vertically))
            return;
        const entry = this._windows.get(window);
        entry.resizedId = window.connect('size-changed', () => {
            this._stopWaitingForNewFrame(window);
            this._saveChange(window);
        });
    }

    _stopWaitingForNewFrame(window) {
        const entry = this._windows.get(window);
        if (entry?.resizedId) {
            window.disconnect(entry.resizedId);
            entry.resizedId = 0;
        }
    }

    /**
     * What this window is, for saving: {key, state} (see rememberWindow), or null when the
     * window is left alone. A window maximised with the window button counts as maximised even
     * if it was tiled before; a tiled window is remembered by its Tile, whose rectangle is read
     * from the record (the window's own frame may still be the one from the drag).
     */
    _stateOf(window) {
        const key = appKeyOf(factsOf(window));
        if (key === null)
            return null;
        const tiled = this._tiledWindows.get(window.get_id());
        const workspace = workspaceOf(window);
        if (window.is_maximized()) {
            return {key, state: {
                frame: plainRect(window.get_frame_rect()),
                maximized: true,
                sizeBefore: tiled?.sizeBefore,
                workspace,
            }};
        }
        if (tiled)
            return {key, state: {frame: tiled.frame, tile: tiled.tile, sizeBefore: tiled.sizeBefore, workspace}};
        return {key, state: {frame: plainRect(window.get_frame_rect()), workspace}};
    }

    /**
     * The user took hold of a window to move or resize it. Notes what it is now: only a window
     * that is free (in no Tile, not maximised, not in a GNOME half) can have its size replaced
     * by the user resizing it (ADR 0016).
     */
    _onGrabBegin(window, op) {
        this._stopFollowingOpeningSize(window);
        this._stopWaitingForNewFrame(window); // the end of the grab saves it
        this._stopWaitingForResizeAnswer(window);
        const entry = this._windows.get(window);
        if (!entry)
            return;
        const {width, height} = window.get_frame_rect();
        entry.grab = {free: this._isFree(window), size: {width, height}, op};
    }

    /**
     * Whether the window the user just took hold of sits in no Tile and is not maximised, in a
     * GNOME half or full screen. Drag-to-snap has dropped its record by now, so a Tile is told by
     * the window's frame, as when SnapTile starts. Not the whole-screen Tile: a free window as
     * large as the work area is pulled in by the margin to that very frame (ADR 0018), so
     * drag-to-snap is asked what the window was.
     */
    _isFree(window) {
        if (isMaximizedOrHalf(window) || window.is_fullscreen())
            return false;
        const monitor = window.get_monitor();
        if (monitor < 0)
            return true;
        const tile = tileOfFrame(plainRect(window.get_frame_rect()),
            plainRect(Main.layoutManager.getWorkAreaForMonitor(monitor)),
            this._monitorSizes.lookOf(monitor).margin);
        return tile === null || (tile === 'full' && !this._dragSnap.wasInFullTileAtGrab(window));
    }

    /**
     * The user let go of a window after moving or resizing it (mouse or keyboard). Drag-to-snap
     * handles the same signal first (it is enabled first) and records a snapped window as
     * tiled, so a drop into a Tile is saved as that Tile and not as a free place. The size is
     * saved as the application's free size only if a free window was resized (ADR 0016).
     *
     * After a resize the application may draw the last size only after the grab ended, so each
     * size change in the next moment saves the window again (ADR 0023).
     */
    _saveAfterGrab(window, op) {
        const entry = this._windows.get(window);
        if (!entry)
            return;
        const grab = entry.grab;
        entry.grab = null;
        const resizing = RESIZE_OPS.has(op) || (grab !== null && RESIZE_OPS.has(grab.op));
        const save = () => {
            let resized = false;
            if (grab?.free && resizing) {
                const {width, height} = window.get_frame_rect();
                resized = width !== grab.size.width || height !== grab.size.height;
            }
            this._saveChange(window, resized);
        };
        save();
        if (resizing)
            this._waitForResizeAnswer(window, save);
    }

    /** Runs `save` on each size change of the window in the moment after a resize ended. */
    _waitForResizeAnswer(window, save) {
        this._stopWaitingForResizeAnswer(window);
        const entry = this._windows.get(window);
        const end = GLib.get_monotonic_time() / 1000 + RESIZE_ANSWER_MS;
        entry.answerId = window.connect('size-changed', () => {
            if (GLib.get_monotonic_time() / 1000 > end) {
                this._stopWaitingForResizeAnswer(window); // a later change is not the user's
                return;
            }
            save();
        });
    }

    _stopWaitingForResizeAnswer(window) {
        const entry = this._windows.get(window);
        if (entry?.answerId) {
            window.disconnect(entry.answerId);
            entry.answerId = 0;
        }
    }

    /**
     * The user changed the window: its place is saved as it is now (ADR 0020).
     * @param {boolean} resized whether the user freely resized it (ADR 0016)
     */
    _saveChange(window, resized = false) {
        const found = this._isMemoryOn() && this._stateOf(window);
        if (!found)
            return;
        if (resized)
            found.state.resized = true;
        const readFor = this._readFor(window);
        this._whenMonitorsKnown(() => this._store(
            rememberWindow(this._places, found.key, found.state, this._monitors(), readFor)));
    }

    /** Runs the save now, or as soon as Mutter has told the monitors' names if it has not yet. */
    _whenMonitorsKnown(save) {
        if (this._monitorSizes.isSettled())
            save();
        else
            this._waiting.push(save);
    }

    /** Carries out the saves that waited for the monitors' names, if the memory is still on. */
    _runWaiting() {
        const waiting = this._waiting;
        this._waiting = [];
        if (!this._isMemoryOn())
            return;
        for (const save of waiting)
            save();
    }

    /** Keeps the places and writes them to the settings if they changed. */
    _store(places) {
        if (places === this._places)
            return;
        this._places = places;
        this._settings.set_string('places', serialisePlaces(places));
    }

    /** Called when a window is shown; places it if it is a new one with a remembered place. */
    _place(window) {
        const entry = this._windows.get(window);
        if (!entry?.arriving)
            return; // already open when the extension was enabled, or shown again after hiding
        entry.arriving = false;
        try {
            this._placeArriving(window, entry);
        } finally {
            // Unless it waits for a window that maximised itself, the placement is over: what
            // happens to the window from now on is the user's doing (ADR 0020).
            entry.settled = entry.unmaximizedId === 0;
        }
    }

    _placeArriving(window, entry) {
        if (!this._isMemoryOn())
            return; // a window that opens while switched off is "already open" once it is on again

        const key = appKeyOf(factsOf(window));
        if (key === null)
            return;

        const siblings = this._openWindowsOf(window, key);
        const isSecond = siblings.length > 0;
        const placement = this._placementOf(window, key, siblings);
        this._rememberOpeningSize(window, key);
        if (placement === null)
            return;

        if (!window.is_maximized() || placement.kind === 'maximized') {
            this._put(window, placement);
            return;
        }
        // An application that maximises itself at start ignores a plain placement, and one
        // asked right after un-maximising loses it (a Tile too). So wait for the window to say
        // it is back to a free size (its next size change), then place it. See
        // docs/research/window-placement-on-wayland.md.
        entry.unmaximizedId = window.connect('size-changed', () => {
            window.disconnect(entry.unmaximizedId);
            entry.unmaximizedId = 0;
            try {
                if (window.is_fullscreen()) // full screen wins, a Tile must not be forced on it
                    return;
                // A second window is asked again: its own default size is only known now. A first
                // window keeps its placement, also if a window of the application opened meanwhile.
                const placementNow = isSecond ?
                    this._placementOf(window, key, this._openWindowsOf(window, key)) : placement;
                if (placementNow)
                    this._put(window, placementNow);
            } finally {
                entry.settled = true;
            }
        });
        window.unmaximize();
    }

    /**
     * The size a window opens with is its application's free size until the user changes it
     * (ADR 0015), so it is remembered the moment the window shows, unless the application knows
     * a free size already or the window does not open free (maximised or full screen). An
     * application may resize its window right after it showed (restoring its own size, as
     * Electron applications do); until the user takes hold of the window, or it is tiled,
     * maximised or closed, the remembered size follows those resizes.
     */
    _rememberOpeningSize(window, key) {
        if (isMaximizedOrHalf(window) || window.is_fullscreen() ||
            freeSizeFor(this._places, key, this._readFor(window)) !== null)
            return;
        const entry = this._windows.get(window);
        this._storeOpeningSize(window, key);
        entry.openingSizeId = window.connect('size-changed', () => {
            if (!this._isMemoryOn() || isMaximizedOrHalf(window) || window.is_fullscreen() ||
                this._tiledWindows.get(window.get_id()) !== null) {
                this._stopFollowingOpeningSize(window);
                return;
            }
            const {width, height} = window.get_frame_rect();
            if (width !== entry.openingSize.width || height !== entry.openingSize.height)
                this._storeOpeningSize(window, key);
        });
    }

    /**
     * Stores the window's frame as the opening size, replacing the place it stored itself before.
     * Once anything else saved the application's place, it stops following for good.
     */
    _storeOpeningSize(window, key) {
        const entry = this._windows.get(window);
        const frame = plainRect(window.get_frame_rect());
        entry.openingSize = {width: frame.width, height: frame.height};
        const remember = () => {
            const places = rememberInitialSize(this._places, key, frame, this._monitors(), entry.openingEntry,
                {workspace: workspaceOf(window), readFor: this._readFor(window)});
            if (places === this._places) { // another window or the user was first
                this._stopFollowingOpeningSize(window);
                return;
            }
            this._store(places);
            entry.openingEntry = this._places[key] ?? null;
        };
        // A known application needs no monitor name for this, so its size is there at once.
        if (Object.hasOwn(this._places, key))
            remember();
        else
            this._whenMonitorsKnown(remember);
    }

    _stopFollowingOpeningSize(window) {
        const entry = this._windows.get(window);
        if (entry?.openingSizeId) {
            window.disconnect(entry.openingSizeId);
            entry.openingSizeId = 0;
        }
    }

    /**
     * The monitors now: the id (undefined until Mutter has told it), the work area, and, as the
     * Edge zones need them, the size in pixels and (if known) millimetres.
     */
    _monitors() {
        return Main.layoutManager.monitors.map((monitor, index) => ({
            id: this._monitorSizes.idOf(index),
            width: monitor.width, height: monitor.height, ...this._monitorSizes.get(index),
            workArea: plainRect(Main.layoutManager.getWorkAreaForMonitor(index)),
        }));
    }

    /**
     * Where a new window of the application goes, or null to leave it to GNOME. The first
     * window gets the remembered place; a further one opens free and offset from the open
     * windows (ADR 0011). `siblings` are the application's other open windows, the most
     * recently used first.
     */
    _placementOf(window, key, siblings) {
        const monitors = this._monitors();
        const workspace = this._readFor(window);
        if (siblings.length === 0)
            return placementFor(this._places, key, monitors, workspace);

        const {width, height} = window.get_frame_rect();
        return placementForSecondWindow(this._places, key, {
            defaultSize: {width, height},
            siblings: siblings.map(other => plainRect(other.get_frame_rect())),
            monitors,
        }, workspace);
    }

    /**
     * Carries out a placement. A Tile goes through the drag's snap path with the earlier size
     * that was remembered (or none): the window's current size is its application's own default
     * and must not become "the size before tiling". A free place or a Tile is held for a short
     * time against the application changing the window on its own (ADR 0023).
     */
    _put(window, placement) {
        switch (placement.kind) {
        case 'free':
            this._freeMargin.place(window, placement.rect);
            break;
        case 'tile':
            this._dragSnap.snapWindow(window, placement, placement.sizeBefore, {hold: true});
            break;
        case 'maximized':
            if (window.get_monitor() !== placement.monitor)
                window.move_to_monitor(placement.monitor);
            if (!window.is_maximized())
                window.maximize();
            break;
        }
    }

    /**
     * The application's other open windows, the most recently used first: shown once, not
     * minimised and not closing, also on another workspace, where GNOME hides them (ADR 0021). A
     * window that is only being created, or is closing, does not count: two windows opened
     * together must not both be taken for the first, and a window opened right after one was
     * closed is the first. Per workspace only those on the window's workspace count (also those on
     * all workspaces).
     */
    _openWindowsOf(window, key) {
        const workspace = this._isPerWorkspace() ? window.get_workspace() : null;
        const others = [...this._windows].filter(([other, entry]) => other !== window &&
            !entry.arriving && !other.minimized && appKeyOf(factsOf(other)) === key &&
            (workspace === null || other.located_on_workspace(workspace)))
            .map(([other]) => other);
        const recentFirst = global.display.get_tab_list(Meta.TabList.NORMAL, null);
        const rank = other => {
            const index = recentFirst.indexOf(other);
            return index === -1 ? recentFirst.length : index; // not in the list: oldest
        };
        return others.sort((a, b) => rank(a) - rank(b));
    }
}

/**
 * The number of the workspace the window is on, or null if it is on all of them (with GNOME's
 * default, every window on a monitor other than the primary one). The number is GNOME's at that
 * moment: when GNOME removes an empty workspace, the places saved for the later numbers stay at
 * their numbers (ADR 0021).
 */
function workspaceOf(window) {
    if (window.is_on_all_workspaces())
        return null;
    return window.get_workspace()?.index() ?? null;
}

/** What the shell knows about a window, in the plain form rememberedPlaces.js asks for. */
function factsOf(window) {
    return {
        normal: window.get_window_type() === Meta.WindowType.NORMAL,
        hasParent: window.get_transient_for() !== null,
        attachedDialog: window.is_attached_dialog(),
        canMove: window.allows_move(),
        // A maximised window reports that it cannot be resized, because it fills the screen.
        canResize: window.allows_resize() || window.is_maximized(),
        fullscreen: window.is_fullscreen(),
        appId: window.get_gtk_application_id(),
        wmClass: window.get_wm_class(),
        gtkWindowPath: window.get_gtk_window_object_path(),
    };
}

// Maximised, or in one of GNOME's own halves (Mutter sees those as maximised in one direction).
// Their size is the screen's, never the window's own.
function isMaximizedOrHalf(window) {
    return window.is_maximized() || window.maximized_horizontally || window.maximized_vertically;
}

function plainRect({x, y, width, height}) {
    return {x, y, width, height};
}
