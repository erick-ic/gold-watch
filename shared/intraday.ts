import type { InstrumentId } from './instruments.js';
import type { HistoryPoint } from './types.js';

/** 仅依赖京东金融实时抓取、无第三方历史分时接口的银行积存金品种 */
export const BANK_GOLD_IDS = ['zsjcg', 'msjcg'] as const;
export type BankGoldId = (typeof BANK_GOLD_IDS)[number];

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface BankIntradayRecord {
  /** 北京时间自然日 YYYY-MM-DD */
  date: string;
  updatedAt: number;
  series: Record<BankGoldId, HistoryPoint[]>;
}

export function isBankGoldId(id: InstrumentId): id is BankGoldId {
  return id === 'zsjcg' || id === 'msjcg';
}

/** 获取时间戳对应的北京时间自然日（YYYY-MM-DD）；中国无夏令时，固定 UTC+8 */
export function getBeijingDateKey(at = Date.now()): string {
  return new Date(at + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

/** 计算北京时间自然日 00:00:00.000 对应的 epoch 毫秒 */
export function getBeijingDayStartMs(dateKey: string): number {
  const match = DATE_KEY_RE.exec(dateKey);
  if (!match) return Number.NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return Date.UTC(year, month - 1, day) - BEIJING_OFFSET_MS;
}

/** 仅保留落在指定北京时间自然日内的有效采样点 */
export function filterPointsForBeijingDay(
  points: readonly HistoryPoint[],
  dateKey: string,
): HistoryPoint[] {
  const dayStart = getBeijingDayStartMs(dateKey);
  if (!Number.isFinite(dayStart)) return [];
  const dayEnd = dayStart + DAY_MS;
  const out: HistoryPoint[] = [];
  for (const point of points) {
    if (
      Number.isFinite(point.t) &&
      Number.isFinite(point.p) &&
      point.p > 0 &&
      point.t >= dayStart &&
      point.t < dayEnd
    ) {
      out.push({ t: point.t, p: point.p });
    }
  }
  return out;
}

/** 合并两组采样点：只保留指定北京时间自然日、按时间戳去重升序并裁剪至上限 */
export function mergeIntradayPoints(
  base: readonly HistoryPoint[],
  incoming: readonly HistoryPoint[],
  dateKey: string,
  max: number,
): HistoryPoint[] {
  const dayStart = getBeijingDayStartMs(dateKey);
  if (!Number.isFinite(dayStart)) return [];
  const dayEnd = dayStart + DAY_MS;

  const map = new Map<number, number>();
  for (const list of [base, incoming]) {
    for (const point of list) {
      if (
        Number.isFinite(point.t) &&
        Number.isFinite(point.p) &&
        point.p > 0 &&
        point.t >= dayStart &&
        point.t < dayEnd
      ) {
        map.set(point.t, point.p);
      }
    }
  }

  const sorted = [...map.entries()].sort((a, b) => a[0] - b[0]);
  const trimmed = sorted.length > max ? sorted.slice(sorted.length - max) : sorted;
  return trimmed.map(([t, p]) => ({ t, p }));
}

export function createEmptyBankIntradayRecord(date: string, updatedAt = 0): BankIntradayRecord {
  return {
    date,
    updatedAt,
    series: {
      zsjcg: [],
      msjcg: [],
    },
  };
}

/** 校验并规范化当日缓存记录；非当日或格式异常返回 null */
export function normalizeBankIntradayRecord(
  raw: unknown,
  expectedDate: string,
  max: number,
): BankIntradayRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (record.date !== expectedDate) return null;
  const rawSeries = record.series;
  if (!rawSeries || typeof rawSeries !== 'object') return null;

  const seriesObj = rawSeries as Record<string, unknown>;
  const zsjcg = Array.isArray(seriesObj.zsjcg)
    ? mergeIntradayPoints([], seriesObj.zsjcg as HistoryPoint[], expectedDate, max)
    : [];
  const msjcg = Array.isArray(seriesObj.msjcg)
    ? mergeIntradayPoints([], seriesObj.msjcg as HistoryPoint[], expectedDate, max)
    : [];

  return {
    date: expectedDate,
    updatedAt:
      typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
        ? record.updatedAt
        : 0,
    series: { zsjcg, msjcg },
  };
}

/** 判断两条升序采样序列是否发生变化（用于跳过无变化的 KV/磁盘写入） */
export function hasSeriesChanged(
  prev: readonly HistoryPoint[],
  next: readonly HistoryPoint[],
): boolean {
  if (prev.length !== next.length) return true;
  if (prev.length === 0) return false;
  const prevLast = prev[prev.length - 1];
  const nextLast = next[next.length - 1];
  if (prevLast.t !== nextLast.t || prevLast.p !== nextLast.p) return true;
  const prevFirst = prev[0];
  const nextFirst = next[0];
  return prevFirst.t !== nextFirst.t || prevFirst.p !== nextFirst.p;
}
