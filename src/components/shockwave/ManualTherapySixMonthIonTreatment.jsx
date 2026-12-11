import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  calculateIonTreatmentAmount,
  getRecentManualTherapyIonTreatmentMonths,
  ION_TREATMENT_UNIT_PRICE,
} from '../../lib/manualTherapyIonTreatmentUtils';

function digitsOnly(value) {
  return String(value ?? '').replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '');
}

function formatAmount(value) {
  const digits = digitsOnly(value);
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function createDrafts(settings, rows) {
  return Object.fromEntries(rows.map((row) => {
    const count = digitsOnly(row.value?.count);
    const storedAmount = digitsOnly(row.value?.amount);
    const amount = storedAmount || (count ? calculateIonTreatmentAmount(count) : '');
    return [row.key, { count, amount }];
  }));
}

export default function ManualTherapySixMonthIonTreatment({
  currentYear,
  currentMonth,
  settings,
  onSave,
}) {
  const rows = useMemo(
    () => getRecentManualTherapyIonTreatmentMonths(settings, currentYear, currentMonth),
    [currentMonth, currentYear, settings]
  );
  const [drafts, setDrafts] = useState(() => createDrafts(settings, rows));
  const draftsRef = useRef(drafts);
  const [savingKey, setSavingKey] = useState(null);
  const saveQueueRef = useRef(Promise.resolve());

  useEffect(() => {
    const nextDrafts = createDrafts(settings, rows);
    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);
  }, [rows, settings]);

  const updateDraft = (row, field, rawValue) => {
    const nextEntry = field === 'count'
      ? (() => {
          const count = digitsOnly(rawValue);
          return {
            count,
            amount: calculateIonTreatmentAmount(count),
          };
        })()
      : {
          ...(draftsRef.current[row.key] || { count: '', amount: '' }),
          amount: formatAmount(rawValue),
        };
    const nextDrafts = {
      ...draftsRef.current,
      [row.key]: nextEntry,
    };
    draftsRef.current = nextDrafts;
    setDrafts(nextDrafts);
  };

  const saveRow = (row) => {
    const value = draftsRef.current[row.key] || { count: '', amount: '' };
    const normalizedCount = digitsOnly(value.count);
    const normalizedAmount = digitsOnly(value.amount)
      || (normalizedCount ? calculateIonTreatmentAmount(normalizedCount) : '');
    const normalized = {
      count: normalizedCount,
      amount: normalizedAmount,
    };
    draftsRef.current = { ...draftsRef.current, [row.key]: normalized };
    setDrafts((current) => ({ ...current, [row.key]: normalized }));
    setSavingKey(row.key);
    saveQueueRef.current = saveQueueRef.current
      .catch(() => undefined)
      .then(() => onSave(row.year, row.month, normalized))
      .finally(() => setSavingKey((current) => (current === row.key ? null : current)));
  };

  return (
    <section className="sw-settlement-card sw-manual-summary-card sw-manual-ion-summary-card">
      <div className="sw-settlement-header">
        <h2>최근 6개월 이온치료 현황</h2>
        <span style={{ fontSize: 12, fontWeight: 700, color: '#64748b' }}>
          1회 {ION_TREATMENT_UNIT_PRICE.toLocaleString('ko-KR')}원 자동계산
        </span>
      </div>
      <div className="sw-six-month-summary-wrap">
        <table className="sw-summary-table sw-manual-ion-summary-table">
          <colgroup>
            <col className="sw-manual-ion-month-column" />
            <col className="sw-manual-ion-count-column" />
            <col className="sw-manual-ion-amount-column" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">월</th>
              <th scope="col">건수</th>
              <th scope="col">총액</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const value = drafts[row.key] || { count: '', amount: '' };
              const isCurrentMonth = index === 0;

              return (
                <tr key={row.key} className={isCurrentMonth ? 'sw-current-month-summary-row' : undefined}>
                  <th scope="row" className="month-label">{row.year}년 {row.month}월</th>
                  <td>
                    <label className="sw-six-month-ion-input-wrap">
                      <input
                        aria-label={`${row.year}년 ${row.month}월 이온치료 건수`}
                        inputMode="numeric"
                        value={value.count}
                        onChange={(event) => updateDraft(row, 'count', event.target.value)}
                        onBlur={() => saveRow(row)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                        }}
                      />
                      <span className="sw-ion-print-value">{value.count || "—"}</span>
                      <span>건</span>
                    </label>
                  </td>
                  <td>
                    <label className="sw-six-month-ion-input-wrap sw-six-month-ion-input-wrap--amount">
                      <input
                        aria-label={`${row.year}년 ${row.month}월 이온치료 총액`}
                        inputMode="numeric"
                        value={formatAmount(value.amount)}
                        onChange={(event) => updateDraft(row, 'amount', event.target.value)}
                        onBlur={() => saveRow(row)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                        }}
                      />
                      <span className="sw-ion-print-value">{formatAmount(value.amount) || "—"}</span>
                      <span>원</span>
                    </label>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {savingKey && <span className="sw-manual-ion-saving">저장 중...</span>}
    </section>
  );
}
