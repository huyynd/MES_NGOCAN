import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { splitNU, setSpecDefinitions, cleanSpecs, specKeyLabel, specLabel, specShort } from '../src/specs.js';

const require = createRequire(import.meta.url);
const backend = require('../backend/src/core/lib/specs.js');

test('tách số và đơn vị của chiều rộng, chiều dài và độ dày', () => {
  for (const [value, num, unit] of [
    ['200 Cm', '200', 'Cm'], ['300 Cm', '300', 'Cm'],
    ['2.5 dem', '2.5', 'dem'], ['2,5 cem', '2.5', 'cem'],
    ['12,75 Cm', '12.75', 'Cm'],
    ['10zem', '10', 'zem'], [' 0 Cm ', '0', 'Cm'], ['123', '123', ''],
    ['', '', ''], [null, '', ''], ['không hợp lệ', '', ''],
  ]) {
    assert.deepEqual(splitNU(value), { num, unit }, String(value));
  }
});

test('thông số đơn hàng và LSX giữ cùng giá trị, thứ tự khóa và nhãn', () => {
  setSpecDefinitions({ defs: backend.SPEC_DEFS, keyOrder: backend.SPEC_NAMES });
  const orderSpecs = { 'Số lớp': '2', 'Chiều ngang (Rộng)': '200 Cm', 'Chiều dài': '300 Cm', 'Độ dày': '2.5 dem', 'Màu sắc': 'TRONG' };
  const productionSpecs = backend.specsFromBody({ specs: orderSpecs });
  assert.deepEqual(cleanSpecs(productionSpecs), orderSpecs);
  assert.equal(backend.buildSpecKey(productionSpecs), '2|300 Cm|200 Cm|2.5 dem|TRONG');
  assert.equal(specKeyLabel(backend.buildSpecKey(productionSpecs)), '2 · 200 Cm · 300 Cm · 2.5 dem · TRONG');
  assert.equal(specShort(productionSpecs), '2 · 200 Cm · 300 Cm · 2.5 dem · TRONG');
  assert.match(specLabel(productionSpecs), /Chiều ngang \(Rộng\): 200 Cm/);
  assert.deepEqual(backend.splitLegacySize('200 Cm × 300 Cm'), { ngang: '200 Cm', dai: '300 Cm' });
});
