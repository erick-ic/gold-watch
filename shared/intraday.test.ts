import { describe, expect, it } from 'vitest';
import {
  filterPointsForBeijingDay,
  getBeijingDateKey,
  getBeijingDayStartMs,
  hasSeriesChanged,
  mergeIntradayPoints,
  normalizeBankIntradayRecord,
} from './intraday.js';

describe('shared/intraday', () => {
  it('computes Beijing natural date keys across midnight accurately', () => {
    // 2026-11-25 23:59:59+08:00 === 2026-11-25T15:59:59Z
    const beforeMidnight = Date.parse('2026-11-25T15:59:59.999Z');
    // 2026-11-26 00:00:00+08:00 === 2026-11-25T16:00:00Z
    const atMidnight = Date.parse('2026-11-25T16:00:00.000Z');

    expect(getBeijingDateKey(beforeMidnight)).toBe('2026-11-25');
    expect(getBeijingDateKey(atMidnight)).toBe('2026-11-26');
    expect(getBeijingDayStartMs('2026-11-26')).toBe(atMidnight);
  });

  it('filters out non-today points and invalid values', () => {
    const dayKey = '2026-11-26';
    const dayStart = getBeijingDayStartMs(dayKey);
    const points = [
      { t: dayStart - 1, p: 768.0 }, // 昨日 23:59:59.999
      { t: dayStart, p: 769.1 }, // 今日 00:00:00.000
      { t: dayStart + 60_000, p: -1 }, // 非法价格
      { t: dayStart + 120_000, p: 769.5 },
      { t: dayStart + 24 * 60 * 60 * 1000, p: 770.0 }, // 次日 00:00:00.000
    ];

    expect(filterPointsForBeijingDay(points, dayKey)).toEqual([
      { t: dayStart, p: 769.1 },
      { t: dayStart + 120_000, p: 769.5 },
    ]);
  });

  it('merges, deduplicates, sorts, and trims intraday points for today only', () => {
    const dayKey = '2026-11-26';
    const dayStart = getBeijingDayStartMs(dayKey);
    const merged = mergeIntradayPoints(
      [
        { t: dayStart - 5000, p: 760 },
        { t: dayStart + 120_000, p: 769.2 },
        { t: dayStart + 60_000, p: 769.1 },
      ],
      [
        { t: dayStart + 120_000, p: 769.25 },
        { t: dayStart + 180_000, p: 769.4 },
      ],
      dayKey,
      2,
    );

    expect(merged).toEqual([
      { t: dayStart + 120_000, p: 769.25 },
      { t: dayStart + 180_000, p: 769.4 },
    ]);
  });

  it('rejects non-today records in normalizeBankIntradayRecord', () => {
    const today = '2026-11-26';
    const yesterday = '2026-11-25';
    const dayStart = getBeijingDayStartMs(today);

    expect(
      normalizeBankIntradayRecord(
        { date: yesterday, updatedAt: dayStart - 1000, series: { zsjcg: [], msjcg: [] } },
        today,
        100,
      ),
    ).toBeNull();

    const valid = normalizeBankIntradayRecord(
      {
        date: today,
        updatedAt: dayStart + 60_000,
        series: {
          zsjcg: [
            { t: dayStart - 1000, p: 760 },
            { t: dayStart + 60_000, p: 769.57 },
          ],
          msjcg: [{ t: dayStart + 60_000, p: 769.87 }],
        },
      },
      today,
      100,
    );

    expect(valid).toEqual({
      date: today,
      updatedAt: dayStart + 60_000,
      series: {
        zsjcg: [{ t: dayStart + 60_000, p: 769.57 }],
        msjcg: [{ t: dayStart + 60_000, p: 769.87 }],
      },
    });
  });

  it('detects whether series changed', () => {
    const a = [{ t: 1000, p: 769.5 }];
    const b = [{ t: 1000, p: 769.5 }];
    const c = [{ t: 1000, p: 769.6 }];
    const d = [
      { t: 1000, p: 769.5 },
      { t: 2000, p: 769.6 },
    ];

    expect(hasSeriesChanged(a, b)).toBe(false);
    expect(hasSeriesChanged(a, c)).toBe(true);
    expect(hasSeriesChanged(a, d)).toBe(true);
  });
});
