import { stripPatientPrescriptionTag } from './shockwaveSyncUtils.js';

export const STATS_PATIENT_HISTORY_EVENT = 'clinic-open-stats-patient-history';

export const STATS_PATIENT_HISTORY_ROUTES = new Set([
  '/shockwave-stats',
  '/manual-therapy-stats',
  '/shinjang-spray-stats',
  '/combined-stats',
  '/pt-stats',
  '/c-arm-stats',
]);

export function isStatsPatientHistoryRoute(pathname) {
  const normalized = String(pathname || '').trim().replace(/\/+$/, '') || '/';
  return STATS_PATIENT_HISTORY_ROUTES.has(normalized);
}

export function resolveGridRowPatientHistoryTarget(row) {
  if (!row || typeof row !== 'object') return null;
  const rawName = String(row.patient_name || '').trim();
  const cleanName = stripPatientPrescriptionTag(rawName)
    .replace(/\*/g, '')
    .trim();
  const chartNumber = String(row.chart_number || '').trim();
  if (!cleanName && !chartNumber) return null;
  return {
    patientName: cleanName,
    chartNumber,
  };
}

let activeStatsPatientHistoryTarget = null;

export function setActiveStatsPatientHistoryTarget(target) {
  activeStatsPatientHistoryTarget = target && (target.patientName || target.chartNumber)
    ? {
        patientName: String(target.patientName || '').trim(),
        chartNumber: String(target.chartNumber || '').trim(),
      }
    : null;
}

export function getActiveStatsPatientHistoryTarget() {
  return activeStatsPatientHistoryTarget;
}

export function openStatsPatientHistory({ patientName = '', chartNumber = '' } = {}) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(STATS_PATIENT_HISTORY_EVENT, {
    detail: {
      patientName: String(patientName || '').trim(),
      chartNumber: String(chartNumber || '').trim(),
    },
  }));
}
