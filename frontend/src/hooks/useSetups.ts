import { useState, useEffect, useCallback, useRef } from 'react';
import { type EdgeSetup } from '../types';
import { useVoice } from '../context/VoiceContext';
import { useAuth } from '../context/AuthContext';
import { API_BASE } from '../config';
import {
  fetchActiveSetupsDeduped,
  getHydratedActiveSetups,
  getHydratedRunnerSetups,
  invalidateActiveSetupsCache,
  persistRunnerSetupsSWR
} from '../utils/activeSetupsClient';
import { startVisibilityPoll } from '../utils/visibilityPoll';

export function useSetups() {
  const { speak } = useVoice();
  const { user, effectiveRole } = useAuth();
  const userEmail = user?.email || '';
  const userRole = user?.role || '';
  const activeRole = effectiveRole || userRole || 'trader';

  const hydratedInitRef = useRef<{
    setups: EdgeSetup[] | null;
    runners: { runnerSetups: EdgeSetup[]; allRunnerSetups: EdgeSetup[] } | null;
  } | null>(null);

  if (hydratedInitRef.current === null) {
    hydratedInitRef.current = userEmail
      ? {
          setups: getHydratedActiveSetups({ role: activeRole, email: userEmail }) as EdgeSetup[] | null,
          runners: getHydratedRunnerSetups({ role: activeRole, email: userEmail }) as {
            runnerSetups: EdgeSetup[];
            allRunnerSetups: EdgeSetup[];
          } | null,
        }
      : { setups: null, runners: null };
  }

  const [setups, setSetups] = useState<EdgeSetup[]>(() => hydratedInitRef.current?.setups ?? []);
  const [runnerSetups, setRunnerSetups] = useState<EdgeSetup[]>(
    () => hydratedInitRef.current?.runners?.runnerSetups ?? []
  );
  const [allRunnerSetups, setAllRunnerSetups] = useState<EdgeSetup[]>(
    () => hydratedInitRef.current?.runners?.allRunnerSetups ?? []
  );
  const [loading, setLoading] = useState<boolean>(() => hydratedInitRef.current?.setups === null);
  const [error, setError] = useState<string | null>(null);

  const knownSetupIdsRef = useRef<Set<string>>(
    new Set((hydratedInitRef.current?.setups ?? []).map((s) => s.id).filter(Boolean))
  );
  const isInitialFetchRef = useRef<boolean>(true);
  const lastRoleRef = useRef<string>(effectiveRole);
  const isFetchingActiveRef = useRef<boolean>(false);
  const isFetchingRunnersRef = useRef<boolean>(false);

  if (lastRoleRef.current !== effectiveRole) {
    lastRoleRef.current = effectiveRole;
    isInitialFetchRef.current = true;
    knownSetupIdsRef.current.clear();
    invalidateActiveSetupsCache();
  }

  const fetchSetups = useCallback(async (force = false) => {
    if (!userEmail) {
      setSetups([]);
      setRunnerSetups([]);
      setAllRunnerSetups([]);
      setLoading(false);
      setError('Authentication required');
      return;
    }

    const role = effectiveRole || userRole || 'trader';
    const email = encodeURIComponent(userEmail);

    const activeTask = (async () => {
      if (!force && isFetchingActiveRef.current) return;
      isFetchingActiveRef.current = true;
      try {
        const res = await fetchActiveSetupsDeduped(role, userEmail, force);
        if (!res.ok) throw new Error('Failed to fetch setups');
        const currentList: EdgeSetup[] = Array.isArray(res.data?.setups) ? res.data.setups : [];

        // Check for newly discovered signals
        if (!isInitialFetchRef.current && currentList.length > 0) {
          currentList.forEach(setup => {
            if (!knownSetupIdsRef.current.has(setup.id)) {
              const biasStr = (setup.bias || 'long').toUpperCase();
              const inst = setup.instrument || 'Asset';
              speak(`New ${biasStr} signal discovered for ${inst}.`);
            }
          });
        }

        // Update known set
        currentList.forEach(s => knownSetupIdsRef.current.add(s.id));
        isInitialFetchRef.current = false;

        setSetups(currentList);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        // Keep existing setups visible on transient fetch errors instead of wiping to []
      } finally {
        isFetchingActiveRef.current = false;
        setLoading(false);
      }
    })();

    const runnersTask = (async () => {
      if (!force && isFetchingRunnersRef.current) return;
      isFetchingRunnersRef.current = true;
      try {
        const [runnersRes, mtfRunnersRes] = await Promise.all([
          fetch(`${API_BASE}/api/accelerate/runner-setups?role=${role}&email=${email}`),
          fetch(`${API_BASE}/api/mtf-signals/runners?role=${role}`).catch(() => null),
        ]);

        let intraRunners: EdgeSetup[] = [];
        let gotIntra = false;
        if (runnersRes.ok) {
          const runnersData = await runnersRes.json();
          if (Array.isArray(runnersData.setups)) {
            gotIntra = true;
            intraRunners = runnersData.setups.map((s: EdgeSetup) => ({
              ...s,
              trading_style: s.trading_style || 'INTRADAY',
            }));
            setRunnerSetups(intraRunners);
          }
        }

        let mtfRunners: EdgeSetup[] = [];
        let gotMtf = false;
        if (mtfRunnersRes && mtfRunnersRes.ok) {
          const mtfData = await mtfRunnersRes.json();
          if (Array.isArray(mtfData.setups)) {
            gotMtf = true;
            mtfRunners = mtfData.setups;
          }
        }

        if (gotIntra || gotMtf) {
          const merged = [...intraRunners];
          mtfRunners.forEach((m) => {
            if (!merged.some((existing) => existing.id === m.id)) {
              merged.push(m);
            }
          });
          setAllRunnerSetups(merged);
          persistRunnerSetupsSWR(role, userEmail, intraRunners, merged);
        }
      } catch (rErr) {
        console.warn('Failed to fetch runner setups:', rErr);
      } finally {
        isFetchingRunnersRef.current = false;
      }
    })();

    await Promise.all([activeTask, runnersTask]);
  }, [speak, userEmail, userRole, effectiveRole]);

  const refetch = useCallback(() => fetchSetups(true), [fetchSetups]);

  useEffect(() => {
    return startVisibilityPoll(() => void fetchSetups(false), 15_000, { wakeOnSseEvents: true });
  }, [fetchSetups]);

  return { setups: Array.isArray(setups) ? setups : [], runnerSetups, allRunnerSetups, loading, error, refetch };
}
