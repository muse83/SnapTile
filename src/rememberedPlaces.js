// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 muse83

// The decisions of the window memory (see ADR 0007). Pure logic, no GNOME imports, so it runs
// under plain Node tests. Adapted from the decision part of the reference window memory
// (reference/window-memory/src/frameMemory.ts), cut down to free, tiled and maximised windows.
//
// The places are one plain object, application key -> a Remembered place. The key order is the
// order of use, the application used last comes last. A Remembered place is
//   {frame}                              a free window: its size and position
//   {frame, tile, sizeBefore?}           a tiled window: the Tile (one of the 14, by name), the
//                                        rectangle of that Tile (this is also what tells the
//                                        monitor) and the size from before tiling, if one is known
//                                        (the one the application had, if the window has none)
//   {frame, maximized: true, sizeBefore?}  a window maximised with the window button; the frame
//                                        is the last position, as a fallback for the monitor
// sizeBefore is {width, height}. An unknown free size is never invented: it is left out.
// The free size of an application (ADR 0016) is the size of its free entry, or the sizeBefore of
// the others. Only rememberWindow with `resized` and rememberInitialSize replace it; moving,
// tiling and maximising keep it, whatever size the window has at that moment. Only changes the
// user makes to a window are saved, never a close or a disable (ADR 0020).
// Each of them may also hold `monitor`, the id of the monitor the window was on (see ADR 0012),
// and a free window `offset`, {x, y}: its position relative to that monitor's work area. Both
// are left out when the monitor had no id; the frame is then all that tells the monitor.
// And `workspace`, the number of the workspace the window was on, counted from 0, or null for a
// window on all workspaces. It is left out for the first workspace, 0, so places stored by
// earlier versions, which have none, count as places of the first workspace.
//
// A place is always saved with its workspace, and an application keeps one per workspace (ADR
// 0021): the entry is the place saved last, and `otherWorkspaces` holds, the most recent first,
// the places it was last saved with on other workspaces (and the one of a window on all
// workspaces), each of them an entry of its own without `otherWorkspaces`. Which of them a new
// window gets is only decided when it is read: with the setting "same on all workspaces" the
// one saved last, whatever workspace it was on; per workspace the most recent one of the
// window's workspace or of a window on all workspaces (which was on that one too), or none.
// Every function that reads takes `readFor`: the number of the workspace to read for, or
// undefined (left out) for "same on all workspaces".

import {TILES, pixelsPerCm, tileRect} from './tileDecision.js';

// The file chooser Nautilus opens for another application is a plain window of Nautilus
// without a parent (docs/research/window-placement-on-wayland.md), so it only differs from a
// file-manager window by having no GTK window path.
const NAUTILUS = 'org.gnome.Nautilus';

/** How many applications are kept; the least recently used are dropped first (ADR 0007). */
export const MAX_APPLICATIONS = 200;

/** How far a second window of an application is moved right and down from an open one (ADR 0011). */
const SECOND_WINDOW_OFFSET_CM = 1;

/** How many times the offset is added at most when the spot is taken, counted from the open window. */
const MAX_OFFSET_STEPS = 10;

function isFrame(value) {
    return typeof value === 'object' && value !== null &&
        Number.isFinite(value.x) && Number.isFinite(value.y) &&
        Number.isFinite(value.width) && Number.isFinite(value.height) &&
        value.width > 0 && value.height > 0;
}

function isSize(value) {
    return typeof value === 'object' && value !== null &&
        Number.isFinite(value.width) && Number.isFinite(value.height) &&
        value.width > 0 && value.height > 0;
}

function copyFrame({x, y, width, height}) {
    return {x, y, width, height};
}

function copySize({width, height}) {
    return {width, height};
}

/** Whether the value is the number of a workspace: a whole number from 0. */
function isWorkspace(value) {
    return Number.isInteger(value) && value >= 0;
}

function isOffset(value) {
    return typeof value === 'object' && value !== null &&
        Number.isFinite(value.x) && Number.isFinite(value.y);
}

/** The stored entry for a window state, a copy that shares nothing with the state. */
function entryOf({frame, tile, maximized, sizeBefore, monitor, offset, workspace}) {
    const entry = {frame: copyFrame(frame)};
    if (tile)
        entry.tile = tile;
    if (maximized)
        entry.maximized = true;
    if (sizeBefore)
        entry.sizeBefore = copySize(sizeBefore);
    if (monitor) {
        entry.monitor = monitor;
        if (offset)
            entry.offset = {x: offset.x, y: offset.y};
    }
    if (workspace === null || (isWorkspace(workspace) && workspace !== 0))
        entry.workspace = workspace;
    return entry;
}

/** The workspace of a stored place: its number, or null for a window on all workspaces. */
function workspaceOfPlace(place) {
    return 'workspace' in place ? place.workspace : 0;
}

/** The places an application has, the most recent first: its entry, then those of other workspaces. */
function placesOfApp(entry) {
    if (!entry)
        return [];
    const {otherWorkspaces = [], ...own} = entry;
    return [own, ...otherWorkspaces];
}

/** The application's entry made of its places, the most recent first. */
function appOfPlaces([latest, ...others]) {
    return others.length > 0 ? {...latest, otherWorkspaces: others} : latest;
}

/** Where in placesOfApp the place is that a window reads (see the top of this file), or -1. */
function readIndex(entry, readFor) {
    const own = placesOfApp(entry);
    if (readFor === undefined)
        return own.length > 0 ? 0 : -1; // the most recent
    return own.findIndex(place => [null, readFor].includes(workspaceOfPlace(place)));
}

/** The place of the application a window reads (see the top of this file), or null. */
function placeFor(entry, readFor) {
    return placesOfApp(entry)[readIndex(entry, readFor)] ?? null;
}

/** The application's entry once this place was saved: the most recent, and the only one of its workspace. */
function withPlace(entry, place) {
    const workspace = workspaceOfPlace(place);
    return appOfPlaces([place, ...placesOfApp(entry).filter(other => workspaceOfPlace(other) !== workspace)]);
}

/** Whether a stored entry is well formed; a bad optional part makes the whole entry bad. */
function isEntry(entry) {
    if (typeof entry !== 'object' || entry === null || !isFrame(entry.frame))
        return false;
    if ('tile' in entry && !TILES.includes(entry.tile))
        return false;
    if ('maximized' in entry && entry.maximized !== true)
        return false;
    if ('tile' in entry && 'maximized' in entry)
        return false;
    if ('sizeBefore' in entry && !isSize(entry.sizeBefore))
        return false;
    if ('monitor' in entry && (typeof entry.monitor !== 'string' || entry.monitor === ''))
        return false;
    if ('workspace' in entry && entry.workspace !== null && !isWorkspace(entry.workspace))
        return false;
    // A relative position means nothing without the monitor it is relative to.
    return !('offset' in entry) || ('monitor' in entry && isOffset(entry.offset));
}

/** Reads the stored text. Unreadable data gives nothing, corrupt entries are dropped. */
export function parsePlaces(text) {
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
        return {};
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
        return {};

    const places = {};
    for (const [key, entry] of Object.entries(parsed)) {
        if (!isEntry(entry))
            continue;
        // A corrupt place of another workspace is dropped, the others are kept.
        const others = Array.isArray(entry.otherWorkspaces) ? entry.otherWorkspaces : [];
        let app;
        for (const other of others.toReversed()) {
            if (isEntry(other) && !('otherWorkspaces' in other))
                app = withPlace(app, entryOf(other));
        }
        places[key] = withPlace(app, entryOf(entry));
    }
    return keepMostRecent(places);
}

/** The places without the least recently used applications beyond the limit. */
function keepMostRecent(places) {
    const keys = Object.keys(places);
    if (keys.length <= MAX_APPLICATIONS)
        return places;
    const result = {};
    for (const key of keys.slice(keys.length - MAX_APPLICATIONS))
        result[key] = places[key];
    return result;
}

/** The text to store for these places. */
export function serialisePlaces(places) {
    return JSON.stringify(places);
}

/** The free size an entry knows: that of a free window, the earlier one of the others, or null. */
function freeSizeOf(entry) {
    if (!entry)
        return null;
    if (entry.tile || entry.maximized)
        return entry.sizeBefore ? copySize(entry.sizeBefore) : null;
    return copySize(entry.frame);
}

/**
 * The free size the application is known to have, to give a window back when it leaves a Tile
 * (ADR 0015): that of its free window, or the earlier size of a tiled or maximised one. Null
 * when none is known; it is never invented from the size of a Tile.
 * @param {number} [readFor] the workspace to read for (see the top of this file)
 */
export function freeSizeFor(places, key, readFor) {
    return freeSizeOf(placeFor(places[key], readFor));
}

/**
 * The places after the user last changed a window of the application (ADR 0020). The
 * application becomes the most recently used one, and the place is saved for the workspace the
 * window is on, replacing the one saved there before (ADR 0021). The given places are not changed. A state
 * without a frame size, or with a name that is no Tile, is ignored.
 *
 * The free size is the application's, not the window's (ADR 0016): once one is known, it is kept
 * whatever size the window has now, so a window that was shrunk to fit a smaller monitor, grew by
 * itself or sits in a GNOME half cannot replace it. Only a window the user
 * freely resized (`resized`) does. A free window is then remembered at its position with the
 * known free size; a tiled or maximised one with the known free size as its size before tiling.
 * Where none is known, the window's own is taken (its size before tiling, if it has one).
 * @param {{frame: object, tile?: string, maximized?: boolean, sizeBefore?: ?object,
 *   resized?: boolean, workspace?: ?number}} state
 *   what the window is: a free window has only a frame, and `resized` if the user has just
 *   resized it freely (not from a Tile or maximised, not a move); a tiled one the Tile, the
 *   Tile's rectangle as frame and the size from before tiling (null or left out if none is
 *   known); a maximised one the flag and its frame. `workspace` is the number of the workspace
 *   the window is on, null for a window on all workspaces (left out: the first one)
 * @param {{id: ?string, workArea: object}[]} monitors the monitors now, to remember the one the
 *   window is on (the one whose work area is nearest to the centre of its frame) by its id and,
 *   for a free window, the position relative to it. A monitor without an id cannot be
 *   remembered: then the monitor the application had before is kept if the window is still on
 *   it (the old and the new frame are nearest to the same work area, or no monitor is given at
 *   all), else none is stored.
 * @param {number} [readFor] the workspace whose place tells the free size and the monitor known
 *   before (setting "per workspace"), left out for the place saved last (see the top of this file)
 */
export function rememberWindow(places, key, state, monitors = [], readFor = undefined) {
    if (!isFrame(state.frame))
        return places; // for example a window that was never shown
    if (state.tile !== undefined && !TILES.includes(state.tile))
        return places;

    const previous = placeFor(places[key], readFor);
    const known = freeSizeOf(previous);
    const free = !state.maximized && state.tile === undefined;
    const sizeBefore = free ? undefined : known ?? state.sizeBefore;
    const frame = free && known && !state.resized ? {...state.frame, ...known} : state.frame;
    const result = {...places};
    delete result[key]; // re-insert, so the most recently used application stays last
    result[key] = withPlace(places[key],
        entryOf({...state, frame, sizeBefore, ...monitorOf({...state, frame}, monitors, previous)}));
    return keepMostRecent(result);
}

/**
 * The `monitor` and, for a free window, `offset` to remember for this state, or nothing. A save
 * that cannot name the monitor (the nearest one has no id) keeps the one the application had
 * before, if the window is still on it (ADR 0012).
 */
function monitorOf({frame, tile, maximized}, monitors, previous) {
    const index = nearestMonitorIndex(monitors, frame);
    const monitor = monitors[index];
    const free = !tile && !maximized;
    const remembered = (id, area) => ({
        monitor: id,
        ...(free && area ? {offset: {x: frame.x - area.x, y: frame.y - area.y}} : {}),
    });

    if (monitor?.id)
        return remembered(monitor.id, monitor.workArea);
    if (!previous?.monitor)
        return {};
    // Nothing tells the monitors apart, so nothing says the window left its monitor either.
    if (monitors.length === 0)
        return remembered(previous.monitor);
    // That monitor is known by name and the window is on another one.
    if (monitors.some(other => other.id === previous.monitor))
        return {};
    // Names are missing: the window is still on its monitor when the old frame and the new frame
    // are nearest to the same work area of the monitors as they are now.
    return nearestMonitorIndex(monitors, previous.frame) === index ?
        remembered(previous.monitor, monitor.workArea) : {};
}

/**
 * The places after a window of the application opened (ADR 0015): the size it opens with is the
 * application's free size from then on, until a window of it is moved or resized by the user.
 * Nothing changes (the given places are returned) when the application's free size is known
 * already. An unknown application is remembered as a free window with this frame; one whose
 * place is a Tile or maximised, but has no earlier size, keeps that place and gets the size.
 * @param {object[]} monitors as for rememberWindow
 * @param {?object} previous the application's entry as an earlier call stored it for this window,
 *   when the application resized the window itself after it opened: the size counts as unknown
 *   as long as the entry is still exactly that one, so it follows the application, but never
 *   replaces anything the user saved since (ADR 0020), also not a move at the same size
 * @param {{workspace?: ?number, readFor?: number}} where the workspace the window opened on
 *   (null if on all workspaces), saved with the size, and the workspace whose place tells whether
 *   a free size is known, as for rememberWindow (ADR 0021)
 */
export function rememberInitialSize(places, key, frame, monitors = [], previous = null,
    {workspace, readFor} = {}) {
    const index = readIndex(places[key], readFor);
    const own = placesOfApp(places[key]);
    const read = own[index] ?? null;
    const following = previous !== null && sameEntry(places[key], previous);
    if (!isFrame(frame) || (freeSizeOf(read) && !following))
        return places;
    if (!read || (!read.tile && !read.maximized))
        return rememberWindow(places, key, {frame, resized: true, workspace}, monitors, readFor);
    // A Tile or maximised place gets the size where it is, on its own workspace.
    own[index] = entryOf({...read, sizeBefore: frame});
    return {...places, [key]: appOfPlaces(own)};
}

/** Whether two stored entries hold the same place (entryOf writes the parts in a fixed order). */
function sameEntry(a, b) {
    return a !== undefined && JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The places after the user last moved or resized a free window of the application.
 * @param {boolean} resized whether the user freely resized it, as for rememberWindow
 */
export function rememberFree(places, key, frame, resized = false) {
    return rememberWindow(places, key, {frame, resized});
}

/** The index of the work area nearest to the centre of the frame (0 without any work area). */
function nearestIndex(workAreas, frame) {
    const centreX = frame.x + frame.width / 2;
    const centreY = frame.y + frame.height / 2;
    let nearest = 0;
    let nearestDistance = Infinity;
    workAreas.forEach((area, index) => {
        const dx = Math.max(area.x - centreX, 0, centreX - (area.x + area.width));
        const dy = Math.max(area.y - centreY, 0, centreY - (area.y + area.height));
        const distance = dx * dx + dy * dy;
        if (distance < nearestDistance) {
            nearest = index;
            nearestDistance = distance;
        }
    });
    return nearest;
}

/** The index of the monitor whose work area is nearest to the centre of the frame. */
function nearestMonitorIndex(monitors, frame) {
    return nearestIndex(monitors.map(monitor => monitor.workArea), frame);
}

/**
 * Where a new window of the application goes, or null when nothing is remembered (then the
 * application keeps its own size and place). The monitor it was on takes it, found by its id
 * and wherever it sits now; a free window keeps its position relative to that monitor. If that
 * monitor is not there (or no id was remembered), the work area nearest to the centre of the
 * remembered frame takes it, at the remembered absolute position.
 * @param {{id: ?string, workArea: {x: number, y: number, width: number, height: number}}[]} monitors
 * @returns {null |
 *   {kind: 'free', rect: object} |
 *   {kind: 'tile', tile: string, rect: object, workArea: object, monitor: number, sizeBefore: ?object} |
 *   {kind: 'maximized', monitor: number}}
 *   free: the remembered frame, moved back inside and shrunk to fit the work area (without any
 *   monitor it is returned as it is); tile: the Tile's rectangle in the work area, the work
 *   area itself (for the anchoring rule), the index of the monitor and the size to give back
 *   when the window is dragged out, null if none is known; maximized: the index of the monitor in `monitors`.
 *   A window is never sent to another workspace: it opens where the user is (ADR 0021).
 * @param {number} [readFor] the workspace to read for (see the top of this file)
 */
export function placementFor(places, key, monitors, readFor) {
    const entry = placeFor(places[key], readFor);
    if (!entry)
        return null;
    return placementOnMonitor(entry, monitors);
}

function placementOnMonitor(entry, monitors) {
    const frame = copyFrame(entry.frame);
    if (monitors.length === 0)
        return {kind: 'free', rect: frame};

    const ownIndex = entry.monitor === undefined ? -1 : monitors.findIndex(m => m.id === entry.monitor);
    const index = ownIndex !== -1 ? ownIndex : nearestMonitorIndex(monitors, frame);
    const area = monitors[index].workArea;
    if (entry.maximized)
        return {kind: 'maximized', monitor: index};
    if (entry.tile) {
        return {
            kind: 'tile',
            tile: entry.tile,
            rect: tileRect(entry.tile, area),
            workArea: {...area},
            monitor: index,
            sizeBefore: entry.sizeBefore ? copySize(entry.sizeBefore) : null,
        };
    }

    // On its own monitor a free window keeps its place relative to it, wherever the monitor sits now.
    const wanted = ownIndex !== -1 && entry.offset ?
        {...frame, x: area.x + entry.offset.x, y: area.y + entry.offset.y} : frame;
    return {kind: 'free', rect: fitInto(wanted, area)};
}

/** The frame shrunk to the work area if it is larger, and moved back inside if it reaches out. */
function fitInto(frame, area) {
    const width = Math.min(frame.width, area.width);
    const height = Math.min(frame.height, area.height);
    return {
        x: Math.min(Math.max(frame.x, area.x), area.x + area.width - width),
        y: Math.min(Math.max(frame.y, area.y), area.y + area.height - height),
        width,
        height,
    };
}

/**
 * Where a new window goes when the application already has an open window (ADR 0007, ADR 0011): free,
 * never in a Tile and never maximised, with the free size the application remembers (else
 * its own default size), at the position of the most recently used open window moved 1 cm
 * right and down. A spot another window of the application sits on exactly is stepped over
 * with the same offset, at most MAX_OFFSET_STEPS offsets from the open window; the last
 * spot is used even if it is taken. The result is fitted into the work area of the monitor
 * the open window is on (without any monitor it is not fitted).
 * @param {{defaultSize: {width: number, height: number}, siblings: object[], monitors: object[]}} context
 *   defaultSize: the new window's own size, used when no free size is remembered;
 *   siblings: the frames of the application's other open windows, the most recently used
 *   first (at least one); monitors: for each monitor `workArea` and, as for the Edge zones,
 *   `width`, `height`, `widthMm`, `heightMm` (the last two may be missing)
 * @param {number} [readFor] the workspace to read the free size for (see the top of this file)
 * @returns {{kind: 'free', rect: object}}
 */
export function placementForSecondWindow(places, key, {defaultSize, siblings, monitors}, readFor) {
    const open = siblings[0];
    const size = freeSizeOf(placeFor(places[key], readFor)) ?? copySize(defaultSize);
    const monitor = monitors[nearestMonitorIndex(monitors, open)] ?? {};
    const step = Math.round(SECOND_WINDOW_OFFSET_CM * pixelsPerCm(monitor));
    const fit = frame => monitor.workArea ? fitInto(frame, monitor.workArea) : frame;

    let rect;
    for (let steps = 1; steps <= MAX_OFFSET_STEPS; steps++) {
        rect = fit({x: open.x + steps * step, y: open.y + steps * step, ...size});
        if (!siblings.some(sibling => sibling.x === rect.x && sibling.y === rect.y))
            break;
    }
    return {kind: 'free', rect};
}

/**
 * The key of the application a window belongs to, or null for a window the memory leaves
 * alone completely, in both directions: dialogs, windows belonging to another window,
 * full-screen windows, windows that cannot be moved or resized, windows without a
 * recognisable application, and Nautilus's parentless file chooser.
 * @param {{normal: boolean, hasParent: boolean, attachedDialog: boolean, canMove: boolean,
 *   canResize: boolean, fullscreen: boolean, appId: ?string, wmClass: ?string,
 *   gtkWindowPath: ?string}} facts what the shell knows about the window
 */
export function appKeyOf(facts) {
    if (!facts.normal || facts.hasParent || facts.attachedDialog ||
        !facts.canMove || !facts.canResize || facts.fullscreen)
        return null;

    const key = facts.appId || facts.wmClass || null;
    if (key === NAUTILUS && !facts.gtkWindowPath)
        return null;
    return key;
}
