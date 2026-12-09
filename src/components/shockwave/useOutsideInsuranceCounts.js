import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabaseClient';
import { isOutsideInsuranceTableMissing, readOutsideInsuranceCounts } from '../../lib/outsideInsuranceCounts';

const MAX_CACHED_LOOKUPS = 100;

export default function useOutsideInsuranceCounts(charts, revision = 0, { delayMs = 0, cacheMs = 0 } = {}) {
  const requestKey = JSON.stringify([revision, [...new Set(charts.filter(Boolean))].sort()]);
  const [result, setResult] = useState(null);
  const cacheRef = useRef(new Map());

  useEffect(() => {
    const [, chartNumbers] = JSON.parse(requestKey);
    if (chartNumbers.length === 0) return undefined;

    let current = true;
    const cache = cacheRef.current;
    const cached = cache.get(requestKey);
    const hasFreshResult = cached && Date.now() - cached.loadedAt < cacheMs;

    const load = async () => {
      try {
        const counts = hasFreshResult ? cached.counts : await readOutsideInsuranceCounts(supabase, chartNumbers);
        if (cacheMs > 0 && !hasFreshResult) {
          cache.delete(requestKey);
          cache.set(requestKey, { counts, loadedAt: Date.now() });
          if (cache.size > MAX_CACHED_LOOKUPS) cache.delete(cache.keys().next().value);
        }
        if (current) setResult({ requestKey, counts });
      } catch (error) {
        if (!current) return;
        setResult(isOutsideInsuranceTableMissing(error)
          ? { requestKey, unavailable: true }
          : { requestKey, error: true });
      }
    };

    const timer = setTimeout(load, hasFreshResult ? 0 : delayMs);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [cacheMs, delayMs, requestKey]);

  return result?.requestKey === requestKey ? result : null;
}
