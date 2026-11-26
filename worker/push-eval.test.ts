import { describe, expect, it } from 'vitest';
import type { InstrumentId } from '../shared/instruments';
import type { PushSubscriptionRecord } from '../shared/push-types';
import type { MarketSession, MarketSnapshot, Quote } from '../shared/types';
import { evaluateAlertsForSubscription } from './push';

const NOW = Date.parse('2026-11-19T10:00:00+08:00');

function quote(id: InstrumentId, price: number, patch: Partial<Quote> = {}): Quote {
  return {
    id,
    price,
    bid: null,
    ask: null,
    prevClose: null,
    open: null,
    high: null,
    low: null,
    change: null,
    changePct: null,
    quoteTime: NOW,
    source: 'sina',
    derived: false,
    stale: false,
    ...patch,
  };
}

const OPEN: MarketSession = { phase: 'open', label: '交易中', detail: '' };
const CLOSED: MarketSession = { phase: 'closed', label: '已收盘', detail: '' };

function snapshot(quotes: Quote[], phase: MarketSession = OPEN): MarketSnapshot {
  return {
    fetchedAt: NOW,
    usdcny: null,
    quotes,
    sessions: Object.fromEntries(
      quotes.map((item) => [item.id, phase]),
    ) as Record<InstrumentId, MarketSession>,
    degraded: false,
  };
}

function record(
  targets: Partial<Record<InstrumentId, { low: number | null; high: number | null; enabled: boolean }>>,
  runtime: Partial<Record<InstrumentId, { zone: 'inside' | 'outside'; lastTriggeredAt: number }>> = {},
): PushSubscriptionRecord {
  return {
    endpoint: 'https://push.example/ep',
    p256dh: 'x',
    auth: 'y',
    targets: targets as PushSubscriptionRecord['targets'],
    runtime: runtime as PushSubscriptionRecord['runtime'],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe('evaluateAlertsForSubscription', () => {
  it('价格在正常范围内不触发，跌破或涨破阈值时触发一次并记录状态', () => {
    const sub = record({ xauusd: { low: 3700, high: 3750, enabled: true } });
    // 在中间正常范围不触发
    expect(evaluateAlertsForSubscription(sub, snapshot([quote('xauusd', 3720)]), NOW)).toHaveLength(0);
    expect(sub.runtime.xauusd.zone).toBe('outside');

    // 跌破 3700 触发
    const alerts = evaluateAlertsForSubscription(sub, snapshot([quote('xauusd', 3699)]), NOW);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].instrument).toBe('xauusd');
    expect(alerts[0].title).toBe('金价跌破提醒价');
    expect(alerts[0].body).toContain('≤ 3700.00');
    expect(alerts[0].tag).toBe('goldwatch-xauusd');
    expect(sub.runtime.xauusd).toEqual({ zone: 'inside', lastTriggeredAt: NOW });
  });

  it('已处于触发态不会重复触发', () => {
    const sub = record(
      { xauusd: { low: 3700, high: 3750, enabled: true } },
      { xauusd: { zone: 'inside', lastTriggeredAt: NOW - 10_000 } },
    );
    expect(evaluateAlertsForSubscription(sub, snapshot([quote('xauusd', 3690)]), NOW)).toHaveLength(0);
  });

  it('60 秒冷却期内即使再次突破也不触发，冷却结束后恢复', () => {
    const cooling = record(
      { xauusd: { low: 3700, high: 3750, enabled: true } },
      { xauusd: { zone: 'outside', lastTriggeredAt: NOW - 30_000 } },
    );
    expect(evaluateAlertsForSubscription(cooling, snapshot([quote('xauusd', 3760)]), NOW)).toHaveLength(0);

    const expired = record(
      { xauusd: { low: 3700, high: 3750, enabled: true } },
      { xauusd: { zone: 'outside', lastTriggeredAt: NOW - 61_000 } },
    );
    const alerts = evaluateAlertsForSubscription(expired, snapshot([quote('xauusd', 3760)]), NOW);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].title).toBe('金价涨破提醒价');
    expect(alerts[0].body).toContain('≥ 3750.00');
  });

  it('未开启、休市或行情延迟的品种不触发', () => {
    const disabled = record({ xauusd: { low: 3700, high: 3750, enabled: false } });
    expect(evaluateAlertsForSubscription(disabled, snapshot([quote('xauusd', 3690)]), NOW)).toHaveLength(0);

    const enabled = record({ xauusd: { low: 3700, high: 3750, enabled: true } });
    expect(
      evaluateAlertsForSubscription(enabled, snapshot([quote('xauusd', 3690)], CLOSED), NOW),
    ).toHaveLength(0);

    const staleSub = record({ xauusd: { low: 3700, high: 3750, enabled: true } });
    expect(
      evaluateAlertsForSubscription(
        staleSub,
        snapshot([quote('xauusd', 3690, { stale: true })]),
        NOW,
      ),
    ).toHaveLength(0);
  });

  it('多个品种同时触达阈值时全部返回', () => {
    const sub = record({
      au9999: { low: 790, high: 810, enabled: true },
      msjcg: { low: 790, high: 810, enabled: true },
    });
    const alerts = evaluateAlertsForSubscription(
      sub,
      snapshot([quote('au9999', 789), quote('msjcg', 811)]),
      NOW,
    );

    expect(alerts.map((item) => item.instrument).sort()).toEqual(['au9999', 'msjcg']);
    expect(alerts.find((item) => item.instrument === 'au9999')?.title).toBe('金价跌破提醒价');
    expect(alerts.find((item) => item.instrument === 'msjcg')?.title).toBe('金价涨破提醒价');
  });

  it('单边阈值按直观方向判断：low 为 ≤，high 为 ≥', () => {
    const belowOnly = record({ au9999: { low: 795, high: null, enabled: true } });
    expect(evaluateAlertsForSubscription(belowOnly, snapshot([quote('au9999', 795.1)]), NOW)).toHaveLength(0);
    const belowAlerts = evaluateAlertsForSubscription(belowOnly, snapshot([quote('au9999', 795)]), NOW);
    expect(belowAlerts).toHaveLength(1);
    expect(belowAlerts[0].body).toContain('≤ 795.00');

    const aboveOnly = record({ au9999: { low: null, high: 805, enabled: true } });
    expect(evaluateAlertsForSubscription(aboveOnly, snapshot([quote('au9999', 804.9)]), NOW)).toHaveLength(0);
    const aboveAlerts = evaluateAlertsForSubscription(aboveOnly, snapshot([quote('au9999', 805)]), NOW);
    expect(aboveAlerts).toHaveLength(1);
    expect(aboveAlerts[0].body).toContain('≥ 805.00');
  });
});
