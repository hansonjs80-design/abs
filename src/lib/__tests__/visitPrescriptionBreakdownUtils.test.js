import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVisitHistoryCacheKey,
  buildVisitPrescriptionBreakdown,
} from '../visitPrescriptionBreakdownUtils.js';

describe('visitPrescriptionBreakdownUtils', () => {
  it('builds cumulative prescription breakdown up to the hovered visit date', () => {
    const historyRows = [
      { id: 1, date: '2026-10-05', patient_name: '홍길동*', chart_number: '1001', prescription: 'F/R', prescription_count: 1, _table: 'shockwave_patient_logs' },
      { id: 2, date: '2026-10-12', patient_name: '홍길동', chart_number: '1001', prescription: 'F/R', prescription_count: 1, _table: 'shockwave_patient_logs' },
      { id: 3, date: '2026-10-20', patient_name: '홍길동', chart_number: '1001', prescription: '집중충격파', prescription_count: 1, _table: 'shockwave_patient_logs' },
      { id: 4, date: '2026-11-02', patient_name: '홍길동', chart_number: '1001', prescription: 'F/R', prescription_count: 1, _table: 'shockwave_patient_logs' },
      { id: 5, date: '2026-11-10', patient_name: '홍길동', chart_number: '1001', prescription: '집중충격파', prescription_count: 1, _table: 'shockwave_patient_logs' },
      { id: 6, date: '2026-11-18', patient_name: '홍길동', chart_number: '1001', prescription: 'F/R', prescription_count: 1, _table: 'shockwave_patient_logs' },
      // 이후 날짜(11-25)는 11-18 행 호버 시 제외되어야 함
      { id: 7, date: '2026-11-25', patient_name: '홍길동', chart_number: '1001', prescription: '집중충격파', prescription_count: 1, _table: 'shockwave_patient_logs' },
      // 다른 환자 제외
      { id: 8, date: '2026-11-05', patient_name: '김영희', chart_number: '2002', prescription: 'F/R', prescription_count: 1, _table: 'shockwave_patient_logs' },
    ];

    const breakdown = buildVisitPrescriptionBreakdown({
      historyRows,
      targetRow: {
        date: '2026-11-18',
        patient_name: '홍길동',
        chart_number: '1001',
        visit_count: '6',
        prescription: 'F/R',
      },
      treatmentScope: 'shockwave',
    });

    assert.equal(breakdown.totalCount, 6);
    assert.deepEqual(
      breakdown.items.map(({ label, count }) => ({ label, count })),
      [
        { label: 'F/R', count: 4 },
        { label: '집중충격파', count: 2 },
      ]
    );
  });

  it('separates shinjang spray visits from manual therapy and shockwave visits cleanly', () => {
    const historyRows = [
      { id: 1, date: '2026-11-01', patient_name: '강점순', chart_number: '3001', prescription: '신장분사 1', prescription_count: 1, _table: 'shockwave_patient_logs' },
      { id: 2, date: '2026-11-05', patient_name: '강점순', chart_number: '3001', prescription: '신장분사 2', prescription_count: 1, _table: 'shockwave_patient_logs' },
      { id: 3, date: '2026-11-08', patient_name: '강점순', chart_number: '3001', prescription: '도수40분', prescription_count: 1, _table: 'manual_therapy_patient_logs' },
    ];

    assert.equal(buildVisitHistoryCacheKey(historyRows[0]), 'chart:3001');

    const shinjangBreakdown = buildVisitPrescriptionBreakdown({
      historyRows,
      targetRow: historyRows[1],
      treatmentScope: 'shinjang_spray',
    });
    assert.equal(shinjangBreakdown.totalCount, 2);
    assert.deepEqual(
      shinjangBreakdown.items.map(({ label, count }) => ({ label, count })),
      [
        { label: '신장분사 1', count: 1 },
        { label: '신장분사 2', count: 1 },
      ]
    );

    const manualBreakdown = buildVisitPrescriptionBreakdown({
      historyRows,
      targetRow: historyRows[2],
      treatmentScope: 'manual_therapy',
    });
    assert.equal(manualBreakdown.totalCount, 1);
    assert.deepEqual(
      manualBreakdown.items.map(({ label, count }) => ({ label, count })),
      [{ label: '도수40분', count: 1 }]
    );
  });
});
