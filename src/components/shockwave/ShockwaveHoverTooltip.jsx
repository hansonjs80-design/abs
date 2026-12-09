import BodyPartStack, { normalizeBodyPartStackParts } from './BodyPartStack';
import { INSURANCE_USAGE_COLORS } from '../../lib/insuranceUsageUtils';

function TooltipListBlock({ icon, label, items }) {
  return (
    <div className="sw-custom-tooltip-list-block">
      <div className="sw-custom-tooltip-list-heading">
        <span className="sw-custom-tooltip-list-icon">{icon}</span>
        <span className="sw-custom-tooltip-list-label">{label}</span>
      </div>
      <div className="sw-custom-tooltip-list-items">
        {items.map((item, index) => (
          <div key={`${item}-${index}`} className="sw-custom-tooltip-list-row">
            <span className="sw-custom-tooltip-list-marker">•</span>
            <span className="sw-custom-tooltip-list-text">{item}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function TooltipBodyPartLine({ value }) {
  const parts = normalizeBodyPartStackParts(value);

  if (parts.length <= 1) {
    return (
      <div className="sw-custom-tooltip-body-line">
        <span className="sw-custom-tooltip-body-label">🦴 부위:</span>
        <BodyPartStack
          parts={parts}
          className="sw-custom-tooltip-body-values"
        />
      </div>
    );
  }

  return (
    <TooltipListBlock
      icon="🦴"
      label="부위:"
      items={parts}
    />
  );
}

export default function ShockwaveHoverTooltip({ tooltipRef, text, visible, outsideInsuranceSummary }) {
  if (!visible || !text) return null;

  return (
    <div
      ref={tooltipRef}
      className="sw-custom-tooltip"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        opacity: 0,
      }}
    >
      {(() => {
        const lines = text.split('\n');
        const renderedLines = [];

        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index];
          if (line.startsWith('• 실비소진: ') && lines[index + 1]?.startsWith('• 갱신 일자: ')) {
            const category = line.includes('도수치료') ? 'manual' : 'shockwave';
            renderedLines.push(<div key={index} className="sw-custom-tooltip-insurance-card" style={{ marginTop: 7, padding: '7px 9px', background: category === 'manual' ? '#fff7ed' : '#eff6ff', borderRadius: 7 }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
                <span aria-hidden="true">•</span><span>실비소진:</span>
                <strong style={{ color: INSURANCE_USAGE_COLORS[category] }}>{line.slice('• 실비소진: '.length)}</strong>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'baseline', color: '#64748b', marginTop: 3 }}>
                <span aria-hidden="true">•</span><span>갱신 일자:</span><span>{lines[index + 1].slice('• 갱신 일자: '.length)}</span>
              </div>
            </div>);
            index += 1;
            continue;
          }
          if (line.startsWith('• 실비소진: ') || line.startsWith('• 갱신 일자: ')) {
            const isUsage = line.startsWith('• 실비소진: ');
            const category = line.includes('도수치료') ? 'manual' : 'shockwave';
            const prefix = isUsage ? '• 실비소진: ' : '• 갱신 일자: ';
            renderedLines.push(<div key={index} className="sw-custom-tooltip-insurance-line" style={{ display: 'flex', alignItems: 'baseline', gap: '4px' }}>
              <span aria-hidden="true" style={{ width: '1.25em', flexShrink: 0, textAlign: 'center' }}>•</span>
              <span style={{ minWidth: '4.5em' }}>{isUsage ? '실비소진:' : '갱신 일자:'}</span>
              <strong style={{ color: isUsage ? INSURANCE_USAGE_COLORS[category] : undefined }}>{line.slice(prefix.length)}</strong>
            </div>);
            continue;
          }
          const bodyPartPrefix = '🦴 부위: ';
          if (line.startsWith(bodyPartPrefix)) {
            renderedLines.push(
              <TooltipBodyPartLine
                key={index}
                value={line.slice(bodyPartPrefix.length)}
              />
            );
            continue;
          }

          if (line === '📝 메모:') {
            const memoItems = [];
            let nextIndex = index + 1;
            while (nextIndex < lines.length && lines[nextIndex].startsWith('  •')) {
              memoItems.push(lines[nextIndex].trim().replace(/^•\s*/, ''));
              nextIndex += 1;
            }

            if (memoItems.length > 0) {
              renderedLines.push(
                <TooltipListBlock
                  key={index}
                  icon="📝"
                  label="메모:"
                  items={memoItems}
                />
              );
              index = nextIndex - 1;
              continue;
            }
          }

          renderedLines.push(
            <div key={index} className={index === 0 ? 'sw-custom-tooltip-time' : undefined}>
              {index === 0 && line.startsWith('⏱') ? (
                <>
                  <span className="sw-custom-tooltip-clock">⏱</span>
                  {line.slice(1)}
                </>
              ) : line}
            </div>
          );
        }

        return renderedLines;
      })()}
      {outsideInsuranceSummary && (
        <div className="sw-custom-tooltip-outside-insurance">
          <span>타병원 소진:</span>
          <strong>{outsideInsuranceSummary}</strong>
        </div>
      )}
    </div>
  );
}
