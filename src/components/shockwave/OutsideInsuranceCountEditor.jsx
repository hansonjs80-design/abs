import { useState } from 'react';
import { supabase } from '../../lib/supabaseClient';
import {
  MAX_OUTSIDE_INSURANCE_COUNT,
  OUTSIDE_INSURANCE_TREATMENTS,
  parseOutsideInsuranceCount,
  saveOutsideInsuranceCounts,
} from '../../lib/outsideInsuranceCounts';
import useOutsideInsuranceCounts from './useOutsideInsuranceCounts';

function toDraft(counts) {
  return Object.fromEntries(OUTSIDE_INSURANCE_TREATMENTS.map(({ key }) => [key, String(counts[key] ?? '')]));
}

function OutsideInsuranceCountForm({ chart, counts, onSaved }) {
  const [saved, setSaved] = useState(counts);
  const [draft, setDraft] = useState(() => toDraft(counts));
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const savedDraft = toDraft(saved);
  const hasChanges = OUTSIDE_INSURANCE_TREATMENTS.some(({ key }) => draft[key] !== savedDraft[key]);

  const changeValue = (key, value) => {
    setStatus('');
    setDraft((previous) => ({ ...previous, [key]: value }));
  };

  const step = (key, direction) => {
    let count;
    try {
      count = parseOutsideInsuranceCount(draft[key]);
    } catch (error) {
      setStatus(error.message);
      return;
    }
    if (direction < 0 && count == null) return;
    changeValue(key, String(Math.min(MAX_OUTSIDE_INSURANCE_COUNT, Math.max(0, count + direction))));
  };

  const submit = async (event) => {
    event.preventDefault();
    if (saving || !hasChanges) return;
    try {
      OUTSIDE_INSURANCE_TREATMENTS.forEach(({ key }) => parseOutsideInsuranceCount(draft[key]));
    } catch (error) {
      setStatus(error.message);
      return;
    }

    setSaving(true);
    setStatus('');
    try {
      const next = await saveOutsideInsuranceCounts(supabase, chart, draft, saved);
      setSaved(next);
      setDraft(toDraft(next));
      onSaved();
    } catch {
      setStatus('저장하지 못했습니다. 다시 시도해 주세요.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="outside-insurance-form" onSubmit={submit}>
      {OUTSIDE_INSURANCE_TREATMENTS.map(({ key, inputLabel }) => (
        <div className="outside-insurance-row" key={key}>
          <label htmlFor={`outside-insurance-${key}`}>{inputLabel}</label>
          <span className="outside-insurance-stepper">
            <button
              className="context-menu-visit-step"
              type="button"
              aria-label={`${inputLabel} 회차 감소`}
              disabled={saving || Number(draft[key]) <= 0}
              onClick={() => step(key, -1)}
            >
              <span className="context-menu-step-symbol context-menu-step-symbol--minus" />
            </button>
            <input
              id={`outside-insurance-${key}`}
              inputMode="numeric"
              disabled={saving}
              value={draft[key]}
              placeholder="—"
              onChange={(event) => changeValue(key, event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                event.preventDefault();
                step(key, event.key === 'ArrowUp' ? 1 : -1);
              }}
            />
            <span>회</span>
            <button
              className="context-menu-visit-step"
              type="button"
              aria-label={`${inputLabel} 회차 증가`}
              disabled={saving || Number(draft[key]) >= MAX_OUTSIDE_INSURANCE_COUNT}
              onClick={() => step(key, 1)}
            >
              <span className="context-menu-step-symbol context-menu-step-symbol--plus" />
            </button>
          </span>
        </div>
      ))}
      <div className="outside-insurance-form-footer">
        <span>빈칸으로 저장하면 기록을 지웁니다.</span>
        <button className="context-menu-inline-button" type="submit" disabled={saving || !hasChanges}>
          {saving ? '저장 중…' : '저장'}
        </button>
      </div>
      {status && <span className="outside-insurance-error" role="alert">{status}</span>}
    </form>
  );
}

function OutsideInsuranceCountEditor({ chart, onSaved }) {
  const [retry, setRetry] = useState(0);
  const result = useOutsideInsuranceCounts([chart], retry);
  if (!result) return <span role="status">타병원 회차 조회 중…</span>;
  if (result.unavailable) return <span role="status">타병원 회차 저장소를 준비 중입니다.</span>;
  if (result.error) return (
    <div className="outside-insurance-form-footer">
      <span className="outside-insurance-error" role="alert">타병원 회차 조회 실패</span>
      <button className="context-menu-inline-button" type="button" onClick={() => setRetry((previous) => previous + 1)}>다시 조회</button>
    </div>
  );
  return <OutsideInsuranceCountForm chart={chart} counts={result.counts.get(chart)} onSaved={onSaved} />;
}

export function OutsideInsuranceCountSubmenu({ chart, name, open, onOpen, onSaved }) {
  const [hasOpened, setHasOpened] = useState(false);
  const canEdit = Boolean(chart && name);
  const openSubmenu = () => {
    if (!canEdit) return;
    setHasOpened(true);
    onOpen();
  };

  return (
    <>
      <button
        className="outside-insurance-trigger"
        type="button"
        aria-label="타병원 실비 소진 회차 입력"
        aria-expanded={open}
        aria-controls={canEdit ? 'outside-insurance-submenu' : undefined}
        title={canEdit ? '타병원 소진 입력' : '차트번호와 이름이 있는 환자 셀에서 입력할 수 있습니다'}
        disabled={!canEdit}
        onMouseEnter={openSubmenu}
        onFocus={openSubmenu}
        onClick={openSubmenu}
      />
      {canEdit && (
        <div id="outside-insurance-submenu" className="context-menu-submenu context-menu-submenu--outside-insurance">
          {hasOpened && (
            <>
              <div className="outside-insurance-title">{name} ({chart})</div>
              <OutsideInsuranceCountEditor chart={chart} onSaved={onSaved} />
            </>
          )}
        </div>
      )}
    </>
  );
}
