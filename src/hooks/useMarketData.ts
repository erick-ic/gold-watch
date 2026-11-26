import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { INSTRUMENT_IDS, type InstrumentId } from '../../shared/instruments';
import {
  getBeijingDateKey,
  isBankGoldId,
  mergeIntradayPoints,
} from '../../shared/intraday';
import type { HistoryPoint, HistoryResponse, MarketSnapshot, Quote } from '../../shared/types';
import {
  ApiRequestError,
  apiUrl,
  createApiError,
  getApiErrorInfo,
  hasRemoteApi,
  type ApiErrorInfo,
} from '../lib/api';
import { mergePoints } from '../lib/history';
import { loadBankIntradayCache, saveBankIntradayCache } from '../lib/storage';

export type ConnectionState = 'connecting' | 'live' | 'retrying';

/** 分时历史拉取失败或降级后的重试间隔 */
const HISTORY_RETRY_MS = 60_000;

export interface MarketData {
  snapshot: MarketSnapshot | null;
  quotesById: Partial<Record<InstrumentId, Quote>>;
  history: Record<InstrumentId, HistoryPoint[]>;
  connection: ConnectionState;
  error: ApiErrorInfo | null;
  retry: () => void;
  refresh: () => Promise<void>;
}

const BANK_INTRADAY_MAX_POINTS = 900;

function initialHistory(): Record<InstrumentId, HistoryPoint[]> {
  const bankCached = loadBankIntradayCache();
  return INSTRUMENT_IDS.reduce(
    (acc, id) => {
      acc[id] = isBankGoldId(id) ? bankCached[id] : [];
      return acc;
    },
    {} as Record<InstrumentId, HistoryPoint[]>,
  );
}

export function useMarketData(): MarketData {
  const [snapshot, setSnapshot] = useState<MarketSnapshot | null>(null);
  const [history, setHistory] = useState<Record<InstrumentId, HistoryPoint[]>>(initialHistory);
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [error, setError] = useState<ApiErrorInfo | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const lastDataAtRef = useRef(0);
  const refreshRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    const startedAt = Date.now();
    let disposed = false;
    let source: EventSource | null = null;
    let pollTimer: number | undefined;
    let watchdog: number | undefined;
    let hiddenAt = 0;
    // 记录每个品种分时历史的拉取时间与降级状态，失败后自动重试，
    // 避免线上偶发的上游超时导致图表整个会话都停留在零散轮询点
    const historyFetchAt = new Map<InstrumentId, number>();
    const historyStale = new Map<InstrumentId, boolean>();

    function stopPolling(): void {
      if (pollTimer !== undefined) {
        window.clearInterval(pollTimer);
        pollTimer = undefined;
      }
    }

    function applySnapshot(incoming: MarketSnapshot, fromStream: boolean): void {
      if (disposed) return;
      setSnapshot(incoming);
      lastDataAtRef.current = Date.now();
      setConnection('live');
      setError(null);
      setHistory((prev) => {
        const next = { ...prev };
        const now = Date.now();
        const todayKey = getBeijingDateKey(now);
        let bankUpdated = false;
        for (const quote of incoming.quotes) {
          const point = { t: quote.quoteTime ?? incoming.fetchedAt, p: quote.price };
          if (isBankGoldId(quote.id)) {
            if (quote.stale || quote.derived) continue;
            next[quote.id] = mergeIntradayPoints(
              prev[quote.id] ?? [],
              [point],
              todayKey,
              BANK_INTRADAY_MAX_POINTS,
            );
            bankUpdated = true;
          } else {
            next[quote.id] = mergePoints(prev[quote.id] ?? [], [point]);
          }
        }
        if (bankUpdated) {
          saveBankIntradayCache({ zsjcg: next.zsjcg ?? [], msjcg: next.msjcg ?? [] }, now);
        }
        return next;
      });
      if (fromStream) stopPolling();
      retryStaleHistory();
    }

    let quotesPromise: Promise<void> | null = null;
    async function loadQuotes(): Promise<void> {
      // 首屏、主动刷新和轮询共享当前请求，避免慢响应期间叠加请求
      if (quotesPromise) return quotesPromise;
      quotesPromise = (async () => {
        try {
          const response = await fetch(apiUrl('/api/quotes'), {
            headers: { Accept: 'application/json' },
            cache: 'no-store',
          });
          if (!response.ok) throw await createApiError(response);
          const data = (await response.json()) as MarketSnapshot;
          if (!Array.isArray(data?.quotes)) {
            throw new ApiRequestError({
              title: '行情数据异常',
              detail: '接口返回的数据格式不正确，请稍后重试。',
            });
          }
          applySnapshot(data, false);
        } catch (error) {
          if (disposed) return;
          setError(getApiErrorInfo(error));
          if (Date.now() - lastDataAtRef.current > 15_000) {
            setConnection('retrying');
          }
        }
      })().finally(() => {
        quotesPromise = null;
      });
      return quotesPromise;
    }

    async function loadHistory(id: InstrumentId): Promise<void> {
      historyFetchAt.set(id, Date.now());
      try {
        const response = await fetch(apiUrl(`/api/history?id=${encodeURIComponent(id)}`), {
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        });
        if (!response.ok) {
          historyStale.set(id, true);
          return;
        }
        const data = (await response.json()) as HistoryResponse;
        if (disposed || !Array.isArray(data?.points)) {
          historyStale.set(id, true);
          return;
        }
        historyStale.set(id, data.stale === true);
        setHistory((prev) => {
          if (isBankGoldId(id)) {
            const now = Date.now();
            const todayKey = getBeijingDateKey(now);
            const merged = mergeIntradayPoints(
              prev[id] ?? [],
              data.points,
              todayKey,
              BANK_INTRADAY_MAX_POINTS,
            );
            const next = { ...prev, [id]: merged };
            saveBankIntradayCache({ zsjcg: next.zsjcg ?? [], msjcg: next.msjcg ?? [] }, now);
            return next;
          }
          return { ...prev, [id]: mergePoints(prev[id] ?? [], data.points) };
        });
      } catch {
        historyStale.set(id, true);
        // 分时历史缺失时保留会话内采样数据
      }
    }

    function retryStaleHistory(): void {
      const now = Date.now();
      for (const id of INSTRUMENT_IDS) {
        if (!historyStale.get(id)) continue;
        const fetchedAt = historyFetchAt.get(id) ?? 0;
        if (now - fetchedAt < HISTORY_RETRY_MS) continue;
        void loadHistory(id);
      }
    }

    function startPolling(immediate = true): void {
      if (pollTimer !== undefined) return;
      if (immediate) void loadQuotes();
      pollTimer = window.setInterval(() => {
        void loadQuotes();
      }, hasRemoteApi() ? 5_000 : 10_000);
    }

    function connect(): void {
      // serverless 模式没有 SSE 长连接接口，直接轮询
      if (hasRemoteApi()) {
        // 首屏请求已在 connect 前发起，这里只启动后续轮询
        startPolling(false);
        return;
      }
      try {
        source = new EventSource(apiUrl('/api/stream'));
      } catch {
        setConnection('retrying');
        startPolling();
        return;
      }
      source.addEventListener('quotes', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent<string>).data) as MarketSnapshot;
          if (!Array.isArray(data?.quotes)) return;
          applySnapshot(data, true);
        } catch {
          // 忽略格式异常的消息
        }
      });
      source.onerror = () => {
        if (disposed) return;
        startPolling();
        if (Date.now() - lastDataAtRef.current > 20_000) setConnection('retrying');
      };
    }

    function refreshAll(): void {
      void loadQuotes();
      for (const id of INSTRUMENT_IDS) void loadHistory(id);
    }

    // 供下拉刷新等主动刷新场景调用，不影响现有的 SSE / 轮询连接
    refreshRef.current = async () => {
      await loadQuotes();
      await Promise.all(INSTRUMENT_IDS.map((id) => loadHistory(id)));
    };

    function onVisibilityChange(): void {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt !== 0 && Date.now() - hiddenAt > 30_000) refreshAll();
      hiddenAt = 0;
    }

    const onOnline = (): void => refreshAll();
    const onOffline = (): void => setConnection('retrying');

    void loadQuotes();
    for (const id of INSTRUMENT_IDS) void loadHistory(id);
    connect();

    watchdog = window.setInterval(() => {
      if (disposed) return;
      const last = lastDataAtRef.current;
      if (last > 0 && Date.now() - last > 20_000) {
        setConnection('retrying');
        startPolling();
      } else if (last === 0 && Date.now() - startedAt > 10_000) {
        setConnection('retrying');
        startPolling();
      }
    }, 5000);

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      disposed = true;
      source?.close();
      stopPolling();
      if (watchdog !== undefined) window.clearInterval(watchdog);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [retryKey]);

  const retry = useCallback(() => {
    lastDataAtRef.current = 0;
    setError(null);
    setConnection('connecting');
    setRetryKey((key) => key + 1);
  }, []);

  const refresh = useCallback(() => refreshRef.current(), []);

  const quotesById = useMemo(() => {
    const map: Partial<Record<InstrumentId, Quote>> = {};
    for (const quote of snapshot?.quotes ?? []) map[quote.id] = quote;
    return map;
  }, [snapshot]);

  return { snapshot, quotesById, history, connection, error, retry, refresh };
}
