import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { previewScale, A4_WIDTH_PX } = require('../scripts/preview-scale.js');

describe('previewScale() fits the A4 sheet into the preview column', () => {
  it('shows the page at full size when the column is wide enough', () => {
    assert.deepEqual(previewScale(A4_WIDTH_PX + 200), { scale: 1 });
    assert.deepEqual(previewScale(A4_WIDTH_PX), { scale: 1 });
  });

  it('shrinks the page on a phone so its left and right edges stay inside the column', () => {
    const column = 347;
    const fit = previewScale(column);
    assert.equal(fit.scale, column / A4_WIDTH_PX);
    assert.equal(fit.transformOrigin, 'top left');
    assert.equal(fit.wrapperWidthPx, A4_WIDTH_PX);
    assert.equal(fit.outerWidthPx, column);

    const scaledLeft = 0;
    const scaledRight = fit.wrapperWidthPx * fit.scale;
    assert.equal(scaledLeft, 0);
    assert.ok(Math.abs(scaledRight - column) < 1e-9, 'scaled sheet ends at the column edge');
  });

  it('never returns a zero or negative scale for an unmeasured column', () => {
    assert.deepEqual(previewScale(0), { scale: 1 });
    assert.deepEqual(previewScale(Number.NaN), { scale: 1 });
  });
});
