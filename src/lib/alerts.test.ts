import { describe, expect, it } from 'vitest';
import {
  ALERT_COOLDOWN_MS,
  isTriggered,
  matchTriggerSide,
  normalizeRange,
  parseBounds,
  positionState,
  shouldTrigger,
} from './alerts';

describe('normalizeRange', () => {
  it('treats missing and non-positive bounds as null', () => {
    expect(normalizeRange(null)).toBeNull();
    expect(normalizeRange({ low: null, high: null })).toBeNull();
    expect(normalizeRange({ low: 0, high: -1 })).toBeNull();
    expect(normalizeRange({ low: Number.NaN, high: 100 })).toEqual({ low: null, high: 100 });
  });

  it('swaps inverted bounds', () => {
    expect(normalizeRange({ low: 900, high: 800 })).toEqual({ low: 800, high: 900 });
  });
});

describe('matchTriggerSide / isTriggered', () => {
  it('triggers when price falls to/below low or rises to/above high', () => {
    expect(matchTriggerSide({ low: 100, high: 200 }, 100)).toBe('below');
    expect(matchTriggerSide({ low: 100, high: 200 }, 99.99)).toBe('below');
    expect(matchTriggerSide({ low: 100, high: 200 }, 200)).toBe('above');
    expect(matchTriggerSide({ low: 100, high: 200 }, 200.01)).toBe('above');
    expect(matchTriggerSide({ low: 100, high: 200 }, 150)).toBeNull();
    expect(isTriggered({ low: 100, high: 200 }, 150)).toBe(false);
    expect(isTriggered({ low: 100, high: 200 }, 99)).toBe(true);
    expect(isTriggered({ low: 100, high: 200 }, 201)).toBe(true);
  });

  it('supports one-sided thresholds intuitively', () => {
    // 仅设跌破价：<= 100 触发，> 100 不触发
    expect(matchTriggerSide({ low: 100, high: null }, 99)).toBe('below');
    expect(matchTriggerSide({ low: 100, high: null }, 100)).toBe('below');
    expect(matchTriggerSide({ low: 100, high: null }, 101)).toBeNull();

    // 仅设涨破价：>= 200 触发，< 200 不触发
    expect(matchTriggerSide({ low: null, high: 200 }, 201)).toBe('above');
    expect(matchTriggerSide({ low: null, high: 200 }, 200)).toBe('above');
    expect(matchTriggerSide({ low: null, high: 200 }, 199)).toBeNull();
  });

  it('rejects non-finite prices', () => {
    expect(isTriggered({ low: 100, high: 200 }, Number.NaN)).toBe(false);
    expect(isTriggered({ low: 100, high: 200 }, Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe('positionState', () => {
  const bounds = { low: 100, high: 200 };

  it('reports watching between thresholds and below/above when triggered', () => {
    expect(positionState(null, 150)).toBe('unset');
    expect(positionState(bounds, 150)).toBe('watching');
    expect(positionState(bounds, 200)).toBe('above');
    expect(positionState(bounds, 201)).toBe('above');
    expect(positionState(bounds, 100)).toBe('below');
    expect(positionState(bounds, 99)).toBe('below');
    expect(positionState(bounds, Number.NaN)).toBe('unset');
  });
});

describe('shouldTrigger', () => {
  const bounds = { low: 100, high: 200 };
  const now = 1_700_000_000_000;

  it('uses a one-minute cooldown', () => {
    expect(ALERT_COOLDOWN_MS).toBe(60_000);
  });

  it('fires only when price crosses into triggered side', () => {
    expect(
      shouldTrigger({ bounds, price: 99, wasTriggered: false, lastTriggeredAt: 0, now }),
    ).toBe(true);
    expect(
      shouldTrigger({ bounds, price: 99, wasTriggered: true, lastTriggeredAt: 0, now }),
    ).toBe(false);
    expect(
      shouldTrigger({ bounds, price: 150, wasTriggered: false, lastTriggeredAt: 0, now }),
    ).toBe(false);
    expect(
      shouldTrigger({ bounds, price: 200, wasTriggered: false, lastTriggeredAt: 0, now }),
    ).toBe(true);
  });

  it('respects the cooldown window', () => {
    expect(
      shouldTrigger({
        bounds,
        price: 205,
        wasTriggered: false,
        lastTriggeredAt: now - 1000,
        now,
      }),
    ).toBe(false);
    expect(
      shouldTrigger({
        bounds,
        price: 205,
        wasTriggered: false,
        lastTriggeredAt: now - ALERT_COOLDOWN_MS,
        now,
      }),
    ).toBe(true);
  });
});

describe('parseBounds', () => {
  it('accepts empty inputs as unbounded', () => {
    expect(parseBounds('', '  ')).toEqual({ ok: true, low: null, high: null });
  });

  it('strips thousands separators and rounds to cents', () => {
    expect(parseBounds('3,850.555', '3,900')).toEqual({
      ok: true,
      low: 3850.56,
      high: 3900,
    });
  });

  it('rejects inverted or equal bounds', () => {
    const inverted = parseBounds('900', '800');
    expect(inverted.ok).toBe(false);
    if (!inverted.ok) expect(inverted.error).toContain('跌破提醒价');

    const equal = parseBounds('800', '800');
    expect(equal.ok).toBe(false);
  });

  it('rejects malformed and out-of-range values', () => {
    expect(parseBounds('abc', '')).toMatchObject({ ok: false });
    expect(parseBounds('', '1e9')).toMatchObject({ ok: false });
    expect(parseBounds('-1', '')).toMatchObject({ ok: false });
  });
});
