// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 muse83

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {DragSnap} from './dragSnap.js';
import {EdgeTilingHint} from './edgeTilingHint.js';
import {FreeMargin} from './freeMargin.js';
import {GnomeHalves} from './gnomeHalves.js';
import {KeyboardTiling} from './keyboardTiling.js';
import {MonitorSizes} from './monitorSizes.js';
import {TiledWindows} from './tiledWindows.js';
import {WindowLook} from './windowLook.js';
import {WindowMemory} from './windowMemory.js';

export default class SnapTileExtension extends Extension {
    enable() {
        this._edgeTilingHint = new EdgeTilingHint();
        this._edgeTilingHint.show();
        this._monitorSizes = new MonitorSizes();
        this._monitorSizes.enable();
        this._tiledWindows = new TiledWindows();
        this._dragSnap = new DragSnap(this._monitorSizes, this._tiledWindows);
        this._dragSnap.enable();
        this._windowLook = new WindowLook(this._monitorSizes);
        this._windowLook.enable();
        this._freeMargin = new FreeMargin(this._monitorSizes, this._tiledWindows);
        this._freeMargin.enable();
        const settings = this.getSettings();
        this._windowMemory = new WindowMemory(settings, this._tiledWindows, this._dragSnap,
            this._monitorSizes, this._freeMargin);
        this._windowMemory.enable();
        this._gnomeHalves = new GnomeHalves(this._dragSnap);
        this._gnomeHalves.enable();
        this._keyboardTiling = new KeyboardTiling(settings, this._dragSnap);
        this._keyboardTiling.enable();
    }

    disable() {
        // GNOME calls this on every screen lock (also on suspend) and enable() again on unlocking:
        // SnapTile does not run on the lock screen (ADR 0024).
        this._gnomeHalves?.destroy();
        this._gnomeHalves = null;
        this._keyboardTiling?.destroy();
        this._keyboardTiling = null;
        this._windowMemory?.destroy();
        this._windowMemory = null;
        this._freeMargin?.destroy();
        this._freeMargin = null;
        this._windowLook?.destroy();
        this._windowLook = null;
        this._dragSnap?.destroy();
        this._dragSnap = null;
        this._tiledWindows?.clear();
        this._tiledWindows = null;
        this._monitorSizes?.destroy();
        this._monitorSizes = null;
        this._edgeTilingHint?.destroy();
        this._edgeTilingHint = null;
    }
}
