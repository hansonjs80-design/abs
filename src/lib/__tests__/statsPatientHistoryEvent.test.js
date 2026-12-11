import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getActiveStatsPatientHistoryTarget,
  isStatsPatientHistoryRoute,
  resolveGridRowPatientHistoryTarget,
  setActiveStatsPatientHistoryTarget,
} from '../statsPatientHistoryEvent.js';

describe('statsPatientHistoryEvent utilities', () => {
  it('enables global stats patient history on stats routes only and not on scheduler', () => {
    assert.equal(isStatsPatientHistoryRoute('/shockwave-stats'), true);
    assert.equal(isStatsPatientHistoryRoute('/manual-therapy-stats'), true);
    assert.equal(isStatsPatientHistoryRoute('/shinjang-spray-stats'), true);
    assert.equal(isStatsPatientHistoryRoute('/combined-stats'), true);
    assert.equal(isStatsPatientHistoryRoute('/pt-stats'), true);
    assert.equal(isStatsPatientHistoryRoute('/c-arm-stats'), true);
    assert.equal(isStatsPatientHistoryRoute('/shockwave'), false);
    assert.equal(isStatsPatientHistoryRoute('/'), false);
  });

  it('extracts clean patient name and chart number from stats grid rows', () => {
    assert.deepEqual(
      resolveGridRowPatientHistoryTarget({ patient_name: '강점순40*', chart_number: ' 1234 ' }),
      { patientName: '강점순', chartNumber: '1234' }
    );
    assert.equal(resolveGridRowPatientHistoryTarget({ patient_name: '', chart_number: '' }), null);
  });

  it('tracks active selected patient target for Ctrl/Cmd+F shortcut', () => {
    setActiveStatsPatientHistoryTarget({ patientName: '홍길동', chartNumber: '5678' });
    assert.deepEqual(getActiveStatsPatientHistoryTarget(), {
      patientName: '홍길동',
      chartNumber: '5678',
    });
    setActiveStatsPatientHistoryTarget(null);
    assert.equal(getActiveStatsPatientHistoryTarget(), null);
  });
});
