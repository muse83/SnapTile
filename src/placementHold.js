// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 muse83

// Holding the place the window memory gave a new window (ADR 0023). Pure logic, no GNOME imports.

// How often a window is put back before SnapTile gives up on it: an application that always
// takes its own size again would otherwise be resized back and forth.
export const MAX_PUT_BACKS = 3;

// How long after SnapTile asked for the place a change by the application is put back, in
// milliseconds (maintainer decision): long enough for a slow cold start after a login, short enough
// that an application resizing its window on purpose later keeps the size it chose.
export const HOLD_TIME_MS = 5000;

/**
 * Starts holding `target`, the frame SnapTile just asked for, for a window whose frame is `frame`
 * now; `now` in milliseconds.
 */
export function holdPlace(target, frame, now) {
    // Mutter tells no change when the window has the frame already, so that is the answer.
    return {target: {...target}, since: now, answer: sameRect(frame, target) ? {...frame} : null, putBacks: 0};
}

/**
 * The window's frame changed to `frame`. Returns the hold from now on and whether the window is to
 * be put back at the target.
 */
export function afterChange(hold, frame, now) {
    if (now - hold.since > HOLD_TIME_MS)
        return {hold: null, putBack: false};
    if (hold.answer === null || sameRect(frame, hold.answer) || sameRect(frame, hold.target))
        return {hold: {...hold, answer: {...frame}}, putBack: false};
    if (hold.putBacks >= MAX_PUT_BACKS)
        return {hold: null, putBack: false};
    // The answer to the put back is the earlier answer or the target, both taken above. An
    // application that ignores it leaves the frame as it is and Mutter tells nothing, so the next
    // change is its own again.
    return {hold: {...hold, putBacks: hold.putBacks + 1}, putBack: true};
}

/**
 * SnapTile itself asked for another frame (a pull-in by the margin, a window hung at the corner of
 * its Tile): the next change is the answer to that request, not the application's own.
 */
export function awaitAnswer(hold) {
    return {...hold, answer: null};
}

export function sameRect(a, b) {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
