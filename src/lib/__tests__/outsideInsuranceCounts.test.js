import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  formatOutsideInsuranceCounts,
  isOutsideInsuranceTableMissing,
  parseOutsideInsuranceCount,
  readOutsideInsuranceCounts,
  saveOutsideInsuranceCounts,
} from '../outsideInsuranceCounts.js';

test('distinguishes an explicit zero from a cleared count and rejects invalid counts', () => {
  assert.equal(parseOutsideInsuranceCount(''), null);
  assert.equal(parseOutsideInsuranceCount('000'), 0);
  assert.equal(parseOutsideInsuranceCount('12'), 12);
  for (const invalid of ['-1', '1.5', '1e2', '2147483648']) {
    assert.throws(() => parseOutsideInsuranceCount(invalid));
  }
  assert.deepEqual(formatOutsideInsuranceCounts({ shockwave: 0, manual: null }), ['충격파 0회']);
  assert.deepEqual(formatOutsideInsuranceCounts({ shockwave: 0, manual: 4 }, { hideZero: true }), ['도수치료 4회']);
  assert.deepEqual(formatOutsideInsuranceCounts({ shockwave: 0, manual: 0 }, { hideZero: true }), []);
});

test('identifies an unapplied table separately from connectivity and access failures', () => {
  assert.equal(isOutsideInsuranceTableMissing({ code: 'PGRST205' }), true);
  assert.equal(isOutsideInsuranceTableMissing({ code: '42P01' }), true);
  assert.equal(isOutsideInsuranceTableMissing({ code: '42501' }), false);
  assert.equal(isOutsideInsuranceTableMissing(new Error('offline')), false);
});

test('loads separate fixed values by exact chart, including leading zeros and missing records', async () => {
  const client = {
    from: () => ({
      select: () => ({
        in: async (column, values) => {
          assert.equal(column, 'chart_number');
          assert.deepEqual(values, ['0012', '12', '99']);
          return { data: [
            { chart_number: '0012', treatment: 'shockwave', visit_count: 3 },
            { chart_number: '0012', treatment: 'manual', visit_count: 6 },
            { chart_number: '12', treatment: 'manual', visit_count: 2 },
            { chart_number: '99', treatment: 'manual', visit_count: null },
          ] };
        },
      }),
    }),
  };
  const byChart = await readOutsideInsuranceCounts(client, ['0012', '12', '0012', '99']);
  assert.deepEqual(byChart.get('0012'), { shockwave: 3, manual: 6 });
  assert.deepEqual(byChart.get('12'), { manual: 2 });
  assert.deepEqual(byChart.get('99'), {});
});

test('updates only edited treatments in one upsert, including clearing a count', async () => {
  const writes = [];
  const client = {
    from: (table) => ({
      upsert(rows, options) {
        assert.equal(table, 'outside_insurance_counts');
        assert.equal(options.onConflict, 'chart_number,treatment');
        writes.push(rows);
        return { select: async () => ({ data: rows }) };
      },
    }),
  };
  const saved = { shockwave: 3, manual: 6 };
  assert.deepEqual(await saveOutsideInsuranceCounts(client, '0012', { shockwave: '3', manual: '' }, saved),
    { shockwave: 3, manual: null });
  assert.deepEqual(writes, [[{ chart_number: '0012', treatment: 'manual', visit_count: null }]]);
  assert.equal(await saveOutsideInsuranceCounts(client, '0012', { shockwave: '03', manual: '6' }, saved), saved);
  await assert.rejects(saveOutsideInsuranceCounts(client, '0012', { shockwave: '7', manual: '-6' }, saved));
  assert.equal(writes.length, 1);
});

test('does not report a successful save when the database returns no updated rows', async () => {
  const client = { from: () => ({ upsert: () => ({ select: async () => ({ data: [] }) }) }) };
  await assert.rejects(saveOutsideInsuranceCounts(client, '0012', { shockwave: '2' }, {}), /저장을 확인하지/);
});
