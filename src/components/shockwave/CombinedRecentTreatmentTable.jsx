import { Printer } from 'lucide-react';
import { printSettlementTable } from '../../lib/printSettlementTable';

const formatValue = (value, metric) => `${Number(value || 0).toLocaleString('ko-KR')}${metric === 'amount' ? '원' : metric === 'newPatientCount' ? '명' : '건'}`;

export default function CombinedRecentTreatmentTable({
  treatment,
  label,
  periodLabel,
  cryoModeLabel,
  summaries,
  currentMonthKey,
  viewMode,
  onViewModeChange,
  supportsShinjangApply = false,
  applyShinjang = false,
  onApplyShinjangChange,
  shinjangRateLabel = '',
}) {
  const title = `${periodLabel} ${label} 결산/신환 현황`;
  const shinjangSuffix = supportsShinjangApply && applyShinjang
    ? ` · 신장분사 ${shinjangRateLabel || ''} 적용`.trim()
    : '';
  const printTitle = cryoModeLabel
    ? `${title}${shinjangSuffix ? ` (${shinjangSuffix.replace(/^·\s*/, '')})` : ''} (${cryoModeLabel})`
    : `${title}${shinjangSuffix}`;
  return (
    <section className="combined-stats-recent combined-recent-treatment-card" data-treatment={treatment} data-print-title={printTitle}>
      <div className="combined-stats-recent-heading">
        <h2>{title}</h2>
        <div className="combined-recent-controls">
          {supportsShinjangApply && (
            <label
              className="combined-recent-shinjang-toggle"
              title={shinjangRateLabel ? `신장분사 인센티브 ${shinjangRateLabel} 항목을 합산합니다` : '신장분사 항목을 합산합니다'}
            >
              <input
                type="checkbox"
                checked={Boolean(applyShinjang)}
                onChange={(event) => onApplyShinjangChange?.(event.target.checked)}
              />
              <span>신장분사 적용{shinjangRateLabel ? `(${shinjangRateLabel})` : ''}</span>
            </label>
          )}
          <div className="combined-recent-filter-tabs" role="tablist" aria-label={`${label} 결산 현황 보기 방식`}>
            <button type="button" role="tab" aria-selected={viewMode === 'total-only'} className={`combined-recent-tab-btn ${viewMode === 'total-only' ? 'is-active' : ''}`} onClick={() => onViewModeChange('total-only')}>전체</button>
            <button type="button" role="tab" aria-selected={viewMode === 'detail'} className={`combined-recent-tab-btn ${viewMode === 'detail' ? 'is-active' : ''}`} onClick={() => onViewModeChange('detail')}>상세</button>
          </div>
          <button type="button" className="combined-table-print-button" title="인쇄" onClick={(event) => printSettlementTable(event.currentTarget.closest('section'), printTitle)} aria-label={`${title} 인쇄`}><Printer size={16} /></button>
        </div>
      </div>
      <div className="combined-stats-recent-table-wrap">
        <table>
          <thead><tr><th>월</th><th>건수</th><th>결산 금액</th><th>신환</th></tr></thead>
          <tbody>{summaries.map((summary) => {
            const values = (supportsShinjangApply && applyShinjang
              ? summary.recentTreatmentsWithShinjang?.[treatment]
              : summary.recentTreatments?.[treatment]) || {};
            return (
              <tr key={summary.monthKey} className={summary.monthKey === currentMonthKey ? 'is-current' : undefined}>
                <th>{summary.label}</th>
                {['count', 'amount', 'newPatientCount'].map((metric) => (
                  <td key={metric} className="combined-recent-breakdown-cell">
                    {viewMode === 'total-only' ? (
                      <strong className={metric === 'newPatientCount' ? 'combined-recent-new-patient-pill' : undefined}>
                        {formatValue(values[metric], metric)}
                      </strong>
                    ) : (
                      <div className="combined-recent-breakdown">
                        <div className="combined-recent-breakdown-item combined-recent-breakdown-item--total"><span>전체</span><strong>{formatValue(values[metric], metric)}</strong></div>
                        {(values.details || []).map((detail) => <div key={detail.label} className="combined-recent-breakdown-item"><span>{detail.label}</span><strong>{formatValue(detail[metric], metric)}</strong></div>)}
                      </div>
                    )}
                  </td>
                ))}
              </tr>
            );
          })}</tbody>
        </table>
      </div>
    </section>
  );
}
