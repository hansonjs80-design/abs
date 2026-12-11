import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildDisplayTherapists } from '../../lib/therapistDisplayUtils';
import { formatBodyPartPresetDisplayText } from '../../lib/bodyPartPresetUtils';
import { buildNewPatientsSummary } from '../../lib/newPatientsSummaryUtils';
import {
  openStatsPatientHistory,
  setActiveStatsPatientHistoryTarget,
} from '../../lib/statsPatientHistoryEvent';

export default function ShockwaveNewPatientsView({
  logs,
  visitCountDisplay,
  visitCountStatus,
  therapists,
  currentMonth,
  title,
  monthlyTherapists,
  selectedTherapistNames,
  headerControls = null,
}) {
  const [selectedPatientCellKey, setSelectedPatientCellKey] = useState(null);
  const tableRef = useRef(null);

  const clearPatientSelection = useCallback(() => {
    setSelectedPatientCellKey(null);
    setActiveStatsPatientHistoryTarget(null);
  }, []);

  useEffect(() => {
    const handlePointerDownOutside = (event) => {
      if (event.target?.closest?.('[data-preserve-schedule-selection="true"]')) return;
      if (tableRef.current && !tableRef.current.contains(event.target)) {
        clearPatientSelection();
      }
    };
    document.addEventListener('pointerdown', handlePointerDownOutside);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDownOutside);
      setActiveStatsPatientHistoryTarget(null);
    };
  }, [clearPatientSelection]);

  const safeTherapists = useMemo(() => (Array.isArray(therapists) ? therapists.filter(Boolean) : []), [therapists]);
  const allDisplayTherapists = useMemo(
    () => buildDisplayTherapists(safeTherapists, monthlyTherapists),
    [safeTherapists, monthlyTherapists]
  );
  const displayTherapists = useMemo(() => {
    if (!selectedTherapistNames || selectedTherapistNames.length === 0) return allDisplayTherapists;
    const nameSet = new Set(selectedTherapistNames);
    return allDisplayTherapists.filter((t) => nameSet.has(t.name));
  }, [allDisplayTherapists, selectedTherapistNames]);

  const summary = useMemo(() => buildNewPatientsSummary({
    logs,
    displayTherapists,
    visitCountDisplay,
    visitCountStatus,
  }), [logs, displayTherapists, visitCountDisplay, visitCountStatus]);

  const printColumnWidths = useMemo(() => {
    const therapistCount = Math.max(1, summary.byTherapist.length);
    const groupWidth = 100 / therapistCount;
    const ratios = visitCountDisplay ? [0.16, 0.21, 0.37, 0.26] : [0.18, 0.23, 0.41, 0.18];
    return summary.byTherapist.flatMap(() => ratios.map((ratio) => `${groupWidth * ratio}%`));
  }, [summary.byTherapist, visitCountDisplay]);

  if (!displayTherapists.length) {
    return (
      <div className="sw-stats-empty">
        활성화된 치료사가 없어 신규환자 목록을 계산할 수 없습니다.
        <div className="empty-subtext">설정 탭에서 치료사를 먼저 저장해 주세요.</div>
      </div>
    );
  }

  return (
    <div className="sw-settlement-stack sw-new-patient-stack">
      <div className="sw-settlement-card sw-new-patient-card">
        <div className="sw-settlement-header">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <h2>{title || `${currentMonth}월 충격파 신규환자`}</h2>
            {headerControls}
          </div>
          <div className="sw-settlement-meta">
            <span>총 {summary.totalCount}명</span>
            {visitCountStatus?.isLoading && <span role="status">연결 회차 확인 중…</span>}
            {visitCountStatus?.hasError && <span role="alert">연결 회차를 불러오지 못했습니다. <button type="button" onClick={visitCountStatus.retry}>다시 확인</button></span>}
          </div>
        </div>

        <div className="sw-settlement-table-wrap sw-compact-table-wrap">
          <table ref={tableRef} className="sw-new-patient-table sw-compact-new-patient-table">
            <colgroup>
              {printColumnWidths.map((width, index) => (
                <col key={`new-patient-print-col-${index}`} style={{ width }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {summary.byTherapist.map((item, therapistIndex) => (
                  <th
                    key={item?.therapist?.id || item?.therapist?.name || therapistIndex}
                    colSpan={4}
                    className={`therapist-col therapist-tone-${therapistIndex % 5} therapist-group-end`}
                  >
                    {item?.therapist?.name || ''} ({item.totalCount}명)
                  </th>
                ))}
              </tr>
              <tr>
                {summary.byTherapist.flatMap((item, therapistIndex) => ([
                  <th key={`${item?.therapist?.id || item?.therapist?.name || therapistIndex}-date`} className={`sub-col therapist-tone-${therapistIndex % 5}-sub ${therapistIndex > 0 ? 'therapist-group-start' : ''}`}>날짜</th>,
                  <th key={`${item?.therapist?.id || item?.therapist?.name || therapistIndex}-name`} className={`sub-col therapist-tone-${therapistIndex % 5}-sub`}>이름</th>,
                  <th key={`${item?.therapist?.id || item?.therapist?.name || therapistIndex}-body`} className={`sub-col therapist-tone-${therapistIndex % 5}-sub`}>부위</th>,
                  <th key={`${item?.therapist?.id || item?.therapist?.name || therapistIndex}-visit`} className={`sub-col therapist-tone-${therapistIndex % 5}-sub therapist-group-end`}>회차</th>,
                ]))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: summary.maxRows || 1 }, (_, rowIndex) => (
                <tr key={`new-patient-row-${rowIndex}`}>
                  {summary.byTherapist.flatMap((item, therapistIndex) => {
                    const patient = item.patients[rowIndex];
                    const toneClass = `therapist-tone-${therapistIndex % 5}-cell`;
                    const tKey = item?.therapist?.id || item?.therapist?.name || therapistIndex;
                    const nameCellKey = `${tKey}-${rowIndex}-name`;
                    const hasPatientTarget = Boolean(patient?.historyTarget);
                    const isSelectedPatientCell = hasPatientTarget && selectedPatientCellKey === nameCellKey;
                    return [
                      <td
                        key={`${tKey}-${rowIndex}-date`}
                        className={`${toneClass} ${therapistIndex > 0 ? 'therapist-group-start' : ''}`}
                        onClick={clearPatientSelection}
                      >
                        {patient?.date || ''}
                      </td>,
                      <td
                        key={nameCellKey}
                        className={`patient-name ${toneClass}${hasPatientTarget ? ' is-history-selectable' : ''}${isSelectedPatientCell ? ' is-selected-patient-cell' : ''}`}
                        title={hasPatientTarget ? '더블클릭 또는 Ctrl/Cmd+F로 환자 스케줄 내역 보기' : undefined}
                        onClick={hasPatientTarget ? () => {
                          setSelectedPatientCellKey(nameCellKey);
                          setActiveStatsPatientHistoryTarget(patient.historyTarget);
                        } : clearPatientSelection}
                        onDoubleClick={hasPatientTarget ? () => {
                          setSelectedPatientCellKey(nameCellKey);
                          setActiveStatsPatientHistoryTarget(patient.historyTarget);
                          openStatsPatientHistory(patient.historyTarget);
                        } : undefined}
                      >
                        {patient?.patientName || ''}
                      </td>,
                      <td
                        key={`${tKey}-${rowIndex}-body`}
                        className={toneClass}
                        onClick={clearPatientSelection}
                      >
                        {formatBodyPartPresetDisplayText(patient?.bodyPart)}
                      </td>,
                      <td
                        key={`${tKey}-${rowIndex}-visit`}
                        className={`visit-count ${toneClass} therapist-group-end`}
                        onClick={clearPatientSelection}
                      >
                        {patient?.visitLabel || ''}
                      </td>,
                    ];
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
