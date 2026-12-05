import test from 'node:test';
import assert from 'node:assert/strict';

import {afterChange, awaitAnswer, holdPlace} from '../../src/placementHold.js';

const PLACE = {x: 120, y: 90, width: 520, height: 360}; // the frame SnapTile asked for
const OPENED = {x: 440, y: 226, width: 400, height: 300}; // the frame the window opened with
const ON_GRID = {x: 120, y: 90, width: 515, height: 356}; // a terminal's answer on its character grid

test('the answer to SnapTile\'s request is taken as it is, also one on a character grid', () => {
    const hold = holdPlace(PLACE, OPENED, 0);
    const {putBack} = afterChange(hold, ON_GRID, 100);
    assert.equal(putBack, false);
});

test('a change the application makes on its own after answering is put back', () => {
    const answered = afterChange(holdPlace(PLACE, OPENED, 0), PLACE, 100).hold;
    const {putBack} = afterChange(answered, {...PLACE, width: 700, height: 500}, 1000);
    assert.equal(putBack, true);
});

test('an application that fights the place is put back three times, then the hold ends', () => {
    const own = {...PLACE, width: 700, height: 500};
    let hold = holdPlace(PLACE, OPENED, 0);
    const putBacks = [];
    for (let time = 100; hold !== null && time < 2000; time += 100) {
        const result = afterChange(hold, time % 200 === 100 ? PLACE : own, time); // answer, then its own size
        if (result.putBack)
            putBacks.push(time);
        hold = result.hold;
    }
    assert.deepEqual(putBacks, [200, 400, 600]);
    assert.equal(hold, null);
});

test('a change more than 5 seconds after the place was asked for is the application\'s own and stays', () => {
    const answered = afterChange(holdPlace(PLACE, OPENED, 0), PLACE, 100).hold;
    assert.equal(afterChange(answered, {...PLACE, width: 700}, 5000).putBack, true);
    assert.deepEqual(afterChange(answered, {...PLACE, width: 700}, 5001), {hold: null, putBack: false});
});

test('a window that already has the place it is asked for has answered, so its next own change is put back', () => {
    const hold = holdPlace(PLACE, PLACE, 0); // Mutter tells no change when nothing changes
    assert.equal(afterChange(hold, {...PLACE, width: 700}, 1000).putBack, true);
});

test('a change to exactly the place asked for is taken as the answer, never put back', () => {
    const onGrid = afterChange(holdPlace(PLACE, OPENED, 0), ON_GRID, 100).hold;
    const {hold, putBack} = afterChange(onGrid, PLACE, 1000);
    assert.equal(putBack, false);
    assert.equal(afterChange(hold, {...PLACE, width: 700}, 1100).putBack, true);
});

test('another request of SnapTile itself (a pull-in by the margin) is answered, not put back', () => {
    const answered = afterChange(holdPlace(PLACE, OPENED, 0), PLACE, 100).hold;
    const pulledIn = {...PLACE, x: 3};
    const {hold, putBack} = afterChange(awaitAnswer(answered), pulledIn, 200);
    assert.equal(putBack, false);
    assert.equal(afterChange(hold, pulledIn, 300).putBack, false);
});

test('an application that ignores a put back and changes its window again is put back again', () => {
    // Ignoring it leaves the frame as it is, so Mutter tells nothing; the next change is its own.
    const answered = afterChange(holdPlace(PLACE, OPENED, 0), PLACE, 100).hold;
    const first = afterChange(answered, {...PLACE, width: 700, height: 500}, 1000);
    assert.equal(first.putBack, true);
    assert.equal(afterChange(first.hold, {...PLACE, width: 800, height: 600}, 1200).putBack, true);
});
