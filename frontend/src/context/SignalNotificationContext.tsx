import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import type { EdgeSetup } from '../types';
import { useVoice } from './VoiceContext';
import { useAuth } from './AuthContext';
import { API_BASE } from '../config';
import { translateRationaleToPlainEnglish, translateInvalidationToPlainEnglish } from '../utils/plainLanguage';
import { fetchActiveSetupsDeduped } from '../utils/activeSetupsClient';
import { startVisibilityPoll } from '../utils/visibilityPoll';

export interface SignalToastItem {
  id: string;
  type: 'new_signal' | 'entry_filled' | 'breakeven' | 'tp_hit' | 'sl_hit' | 'invalidated' | 'resolved';
  title: string;
  icon: string;
  instrument: string;
  market: string;
  bias: string;
  detail: string;
  plainEnglish?: string;
  levels?: {
    entry?: string;
    stop?: number;
    tp1?: number;
    tp2?: number;
  };
  rMultiple?: number;
  createdAt: number;
}

export interface LiveActivityItem {
  id: string;
  type: 'new_signal' | 'entry_filled' | 'breakeven' | 'tp_hit' | 'sl_hit' | 'invalidated' | 'resolved';
  title: string;
  icon: string;
  instrument: string;
  market: string;
  bias: string;
  detail: string;
  plainEnglish: string;
  timestamp: string;
  rMultiple?: number;
}

interface SignalNotificationContextType {
  toasts: SignalToastItem[];
  activityLogs: LiveActivityItem[];
  dismissToast: (id: string) => void;
  clearActivityLogs: () => void;
  showActivityFeed: boolean;
  setShowActivityFeed: (show: boolean) => void;
}

const SignalNotificationContext = createContext<SignalNotificationContextType | undefined>(undefined);

export const SignalNotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<SignalToastItem[]>([]);
  const [showActivityFeed, setShowActivityFeed] = useState(false);
  const [activityLogs, setActivityLogs] = useState<LiveActivityItem[]>(() => {
    try {
      const saved = localStorage.getItem('manna_live_activity_logs');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const { speak } = useVoice();
  const { user, effectiveRole } = useAuth();

  const prevSetupsRef = useRef<Map<string, EdgeSetup>>(new Map());
  const prevActiveIdsRef = useRef<Set<string>>(new Set());
  const cachedPastListRef = useRef<EdgeSetup[]>([]);
  const lastPastFetchAtRef = useRef<number>(0);
  const isInitialLoad = useRef(true);
  const isFetchingRef = useRef(false);
  const announcedBERef = useRef<Set<string>>((() => {
    try {
      const saved = localStorage.getItem('manna_announced_be');
      return saved ? new Set(JSON.parse(saved)) : new Set();
    } catch {
      return new Set();
    }
  })());

  const dismissToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const clearActivityLogs = useCallback(() => {
    setActivityLogs([]);
    try { localStorage.removeItem('manna_live_activity_logs'); } catch {}
  }, []);

  const addActivityLog = useCallback((item: Omit<LiveActivityItem, 'id' | 'timestamp'>) => {
    const newItem: LiveActivityItem = {
      ...item,
      id: `log_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
      timestamp: new Date().toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' ET'
    };

    setActivityLogs(prev => {
      const updated = [newItem, ...prev.slice(0, 49)];
      try { localStorage.setItem('manna_live_activity_logs', JSON.stringify(updated)); } catch {}
      return updated;
    });
  }, []);

  const addToast = useCallback((toast: Omit<SignalToastItem, 'id' | 'createdAt'>, plainEnglish: string) => {
    const newToast: SignalToastItem = {
      ...toast,
      plainEnglish,
      id: `toast_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
      createdAt: Date.now()
    };

    setToasts(prev => [newToast, ...prev.slice(0, 3)]); // Keep max 4 visible toasts

    // Add to persistent Live Activity Feed
    addActivityLog({
      type: toast.type,
      title: toast.title,
      icon: toast.icon,
      instrument: toast.instrument,
      market: toast.market,
      bias: toast.bias,
      detail: toast.detail,
      plainEnglish,
      rMultiple: toast.rMultiple
    });

    // Auto fade out after 5 seconds
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== newToast.id));
    }, 5000);
  }, [addActivityLog]);

  const fetchSetups = useCallback(async () => {
    if (!user?.email) {
      isInitialLoad.current = true;
      prevSetupsRef.current.clear();
      return;
    }
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;
    try {
      // Fetch active setups (deduped with useSetups) and only fetch past-setups when an active setup disappears or every 60s
      const role = effectiveRole || user?.role || 'trader';
      const email = encodeURIComponent(user.email);
      const activeRes = await fetchActiveSetupsDeduped(role, user.email);
      if (!activeRes.ok) return;

      const activeData = activeRes.data || {};
      const activeList: EdgeSetup[] = activeData.setups || [];
      const currentActiveIds = new Set(activeList.map((s) => s.id));
      let hadDisappearedActive = false;
      prevActiveIdsRef.current.forEach((id) => {
        if (!currentActiveIds.has(id)) hadDisappearedActive = true;
      });
      prevActiveIdsRef.current = currentActiveIds;

      let pastList: EdgeSetup[] = cachedPastListRef.current;
      const pastStale = Date.now() - lastPastFetchAtRef.current >= 60_000;
      if (isInitialLoad.current || hadDisappearedActive || pastStale) {
        try {
          const pastRes = await fetch(`${API_BASE}/api/accelerate/past-setups?limit=20&role=${role}&email=${email}`);
          if (pastRes.ok) {
            const pastData = await pastRes.json();
            pastList = pastData.setups || [];
            cachedPastListRef.current = pastList;
            lastPastFetchAtRef.current = Date.now();
          }
        } catch {}
      }

      // Combine active + recent past setups
      const combinedList: EdgeSetup[] = [...activeList];
      pastList.forEach(p => {
        if (!combinedList.some(a => a.id === p.id)) {
          combinedList.push(p);
        }
      });

      const newMap = new Map<string, EdgeSetup>();
      combinedList.forEach(s => newMap.set(s.id, s));

      if (!isInitialLoad.current) {
        for (const setup of combinedList) {
          const prev = prevSetupsRef.current.get(setup.id);
          const biasText = (setup.bias || 'LONG').toUpperCase();
          const marketText = (setup.market || 'futures').toUpperCase();
          const entryMid = setup.entry_zone_mid || setup.entry_zone_low || 0;

          if (!prev) {
            // Only fire NEW SIGNAL if setup is actually in awaiting_entry state
            const stateStr = setup.signal_state || setup.state || '';
            if (stateStr === 'awaiting_entry') {
              const plainEng = translateRationaleToPlainEnglish(setup.metadata ? (typeof setup.metadata === 'string' ? JSON.parse(setup.metadata)?.selection_rationale : (setup.metadata as any)?.selection_rationale) : undefined, biasText, setup.instrument);
              speak(`New Signal Discovered. ${biasText} ${setup.instrument}.`);
              addToast({
                type: 'new_signal',
                title: 'NEW SIGNAL DISCOVERED',
                icon: '📡',
                instrument: setup.instrument,
                market: marketText,
                bias: biasText,
                detail: `${biasText} Entry Zone: ${setup.entry_zone_low} - ${setup.entry_zone_high} | Target TP1: ${setup.tp1}`,
                levels: {
                  entry: `${setup.entry_zone_low} - ${setup.entry_zone_high}`,
                  stop: setup.stop,
                  tp1: setup.tp1,
                  tp2: setup.tp2
                }
              }, plainEng);
            }
          } else {
            const prevState = prev.signal_state || prev.state;
            const currState = setup.signal_state || setup.state;

            // 2. ENTRY FILLED
            if (prevState === 'awaiting_entry' && currState === 'active') {
              const plainEng = `Order filled at ${entryMid}! Market price touched our buy zone, so your position is now live.`;
              speak(`Entry Triggered for ${setup.instrument}. Position Filled.`);
              addToast({
                type: 'entry_filled',
                title: 'ENTRY TRIGGERED (POSITION FILLED)',
                icon: '⚡',
                instrument: setup.instrument,
                market: marketText,
                bias: biasText,
                detail: `Position filled at ${(setup as any).entry_price_recorded || entryMid}. Trade is now ACTIVE!`,
                levels: {
                  stop: setup.stop,
                  tp1: setup.tp1
                }
              }, plainEng);
            }

            // 3. MOVE TO BREAKEVEN (+1.0R reached or backend flag)
            const currR = setup.unrealizedR ?? 0;
            const isBE = Boolean((setup as any).is_breakeven === 1 || (setup as any).is_breakeven === true || currR >= 1.0);

            if (isBE && !announcedBERef.current.has(setup.id) && (currState === 'active' || currState === 'runner' || currState === 'resolved')) {
              announcedBERef.current.add(setup.id);
              try {
                localStorage.setItem('manna_announced_be', JSON.stringify(Array.from(announcedBERef.current)));
              } catch {}

              const plainEng = `Trade reached +1.0R profit! Your stop loss moved to entry price. You now have $0 risk on this trade.`;
              speak(`Move Stop Loss to Break Even for ${setup.instrument}. Position is now Risk Free.`);
              addToast({
                type: 'breakeven',
                title: 'MOVE STOP LOSS TO BREAK EVEN',
                icon: '🛡️',
                instrument: setup.instrument,
                market: marketText,
                bias: biasText,
                detail: `Unrealized profit reached +${currR.toFixed(2)}R! Stop loss moved to Entry (Risk Free).`,
                rMultiple: currR
              }, plainEng);
            }

            // 3.5 TRANSITION TO RUNNER TAB (TP1 Hit)
            if (currState === 'runner' && prevState !== 'runner') {
              const plainEng = `Take Profit 1 hit (+2.00R)! Recorded to analytics as 2R win. Trade moved to RUNNERS tab to track for TP2 (+3.00R).`;
              speak(`Take Profit 1 Reached for ${setup.instrument}. Trade logged at 2R and moved to Runners.`);
              addToast({
                type: 'tp_hit',
                title: 'TP1 HIT (+2.00R LOGGED) · MOVED TO RUNNERS TAB',
                icon: '🏃',
                instrument: setup.instrument,
                market: marketText,
                bias: biasText,
                detail: `Target 1 secured (+2.00R)! Logged to analytics and moved to Runners tab to track for TP2 (+3.00R).`,
                rMultiple: setup.r_multiple_1 || 2.0
              }, plainEng);
            }

            // 4. RESOLVED OUTCOMES (Exits & Target Hits)
            if (prevState !== 'resolved' && currState === 'resolved') {
              const outcomeReason = String(setup.invalidation_reason || (setup as any).outcome_type || (setup as any).outcome || '').toLowerCase();
              
              if (outcomeReason.includes('tp2') || prevState === 'runner') {
                if (outcomeReason.includes('tp2')) {
                  const plainEng = `Runner for ${setup.instrument} RESOLVED via Take Profit 2 at ${setup.tp2}! Analytics upgraded from 2R to 3R (+${setup.r_multiple_2 || 3.0}R)!`;
                  speak(`Take Profit 2 Reached for ${setup.instrument}. Analytics upgraded to 3R.`);
                  addToast({
                    type: 'tp_hit',
                    title: 'RUNNER REACHED TP2 HIT (+3.00R)',
                    icon: '🎯',
                    instrument: setup.instrument,
                    market: marketText,
                    bias: biasText,
                    detail: `RESOLVED VIA TP2: Target 2 reached at ${setup.tp2}! Analytics record upgraded from +2.00R to +3.00R!`,
                    rMultiple: setup.r_multiple_2 || 3.0
                  }, plainEng);
                } else {
                  const plainEng = `Runner for ${setup.instrument} RESOLVED via Break Even stop. Initial +2.00R win retained in analytics.`;
                  speak(`Runner Closed at Break Even for ${setup.instrument}. 2R win retained.`);
                  addToast({
                    type: 'breakeven',
                    title: 'RUNNER RESOLVED (2R WIN RETAINED)',
                    icon: '🛡️',
                    instrument: setup.instrument,
                    market: marketText,
                    bias: biasText,
                    detail: `Runner retraced to Break Even. Original +2.00R realized profit remains locked in analytics.`,
                    rMultiple: setup.r_multiple_1 || 2.0
                  }, plainEng);
                }
              } else if (outcomeReason.includes('tp1') || outcomeReason.includes('tp')) {
                const plainEng = `Trade for ${setup.instrument} RESOLVED via Take Profit 2 at ${setup.tp2}! Full profit locked in (+${setup.r_multiple_2 || 3.0}R).`;
                speak(`Take Profit 2 Reached for ${setup.instrument} in Full Profit.`);
                addToast({
                  type: 'tp_hit',
                  title: 'TRADE RESOLVED: TAKE PROFIT 2 HIT',
                  icon: '🎯',
                  instrument: setup.instrument,
                  market: marketText,
                  bias: biasText,
                  detail: `RESOLVED VIA TP2: Target 2 reached at ${setup.tp2}! Realized profit +${setup.r_multiple_2 || 3.0}R!`,
                  rMultiple: setup.r_multiple_2 || 3.0
                }, plainEng);
              } else if (outcomeReason.includes('tp1') || outcomeReason.includes('tp')) {
                const plainEng = `Trade for ${setup.instrument} RESOLVED via Take Profit 1 at ${setup.tp1}! Target secured (+${setup.r_multiple_1 || 2.0}R).`;
                speak(`Take Profit 1 Reached for ${setup.instrument} in Profit.`);
                addToast({
                  type: 'tp_hit',
                  title: 'TRADE RESOLVED: TAKE PROFIT 1 HIT',
                  icon: '🟢',
                  instrument: setup.instrument,
                  market: marketText,
                  bias: biasText,
                  detail: `RESOLVED VIA TP1: Target 1 reached at ${setup.tp1}! Realized profit +${setup.r_multiple_1 || 2.0}R.`,
                  rMultiple: setup.r_multiple_1 || 2.0
                }, plainEng);
              } else if (outcomeReason.includes('be_hit') || outcomeReason.includes('breakeven') || outcomeReason.includes('be') || (setup as any).is_breakeven) {
                const plainEng = `Trade for ${setup.instrument} RESOLVED via Break Even! Price retraced to entry price after hitting profit. Closed at $0 risk (0.00R).`;
                speak(`Break Even Stop Hit for ${setup.instrument}. Trade closed at zero loss.`);
                addToast({
                  type: 'breakeven',
                  title: 'TRADE RESOLVED: BREAK EVEN HIT ($0 LOSS)',
                  icon: '🛡️',
                  instrument: setup.instrument,
                  market: marketText,
                  bias: biasText,
                  detail: `RESOLVED VIA BREAK EVEN: Closed at zero loss (0.00R) after moving stop loss to entry.`,
                  rMultiple: 0.0
                }, plainEng);
              } else if (outcomeReason.includes('sl') || outcomeReason.includes('stop')) {
                const plainEng = `Trade for ${setup.instrument} RESOLVED via Stop Loss at ${setup.stop}. Position closed to protect risk (-1.00R).`;
                speak(`Stop Loss Hit for ${setup.instrument} in Loss.`);
                addToast({
                  type: 'sl_hit',
                  title: 'TRADE RESOLVED: STOP LOSS HIT (-1.00R)',
                  icon: '🛑',
                  instrument: setup.instrument,
                  market: marketText,
                  bias: biasText,
                  detail: `RESOLVED VIA STOP LOSS: Price touched Stop Loss level ${setup.stop}. Trade closed (-1.00R).`,
                  rMultiple: -1.0
                }, plainEng);
              } else {
                const plainEng = `Trade for ${setup.instrument} HAS RESOLVED and position is closed.`;
                speak(`Trade Resolved for ${setup.instrument}.`);
                addToast({
                  type: 'resolved',
                  title: 'TRADE RESOLVED (CLOSED)',
                  icon: '🏁',
                  instrument: setup.instrument,
                  market: marketText,
                  bias: biasText,
                  detail: `RESOLVED: Position closed.`
                }, plainEng);
              }
            }

            // 5. INVALIDATIONS & REPLACEMENTS
            if (prevState !== 'invalidated' && currState === 'invalidated') {
              const reason = setup.invalidation_reason || '';
              const plainEng = translateInvalidationToPlainEnglish(reason);
              speak(`Signal Cancelled for ${setup.instrument}.`);
              addToast({
                type: 'invalidated',
                title: 'SIGNAL CANCELLED',
                icon: '🏃',
                instrument: setup.instrument,
                market: marketText,
                bias: biasText,
                detail: translateInvalidationToPlainEnglish(reason)
              }, plainEng);
            }

            // 6. SIGNAL REPLACED BY ADMIN
            const reasonStr = setup.invalidation_reason || '';
            if (prevState === 'awaiting_entry' && (currState === 'superseded' || reasonStr.includes('replaced'))) {
              const plainEng = `Admin or scanner found a higher-conviction setup for ${setup.instrument}, so the old signal was updated!`;
              speak(`Attention: Pending signal for ${setup.instrument} has been updated and replaced by Admin.`);
              addToast({
                type: 'invalidated',
                title: 'SIGNAL REPLACED BY ADMIN',
                icon: '⚡',
                instrument: setup.instrument,
                market: marketText,
                bias: biasText,
                detail: `The pending signal for ${setup.instrument} was replaced with a new setup candidate.`
              }, plainEng);
            }
          }
        }
      } else {
        isInitialLoad.current = false;
      }

      prevSetupsRef.current = newMap;
    } catch {} finally {
      isFetchingRef.current = false;
    }
  }, [speak, addToast, user?.email, user?.role, effectiveRole]);

  useEffect(() => {
    return startVisibilityPoll(() => void fetchSetups(), 15_000, { wakeOnSseEvents: true });
  }, [fetchSetups]);

  return (
    <SignalNotificationContext.Provider value={{
      toasts,
      activityLogs,
      dismissToast,
      clearActivityLogs,
      showActivityFeed,
      setShowActivityFeed
    }}>
      {children}
    </SignalNotificationContext.Provider>
  );
};

export const useSignalNotifications = () => {
  const context = useContext(SignalNotificationContext);
  if (!context) {
    throw new Error('useSignalNotifications must be used within a SignalNotificationProvider');
  }
  return context;
};

