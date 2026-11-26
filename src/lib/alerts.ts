export interface TargetBounds {
  /** 跌到该价格及以下时提醒（price <= low） */
  low: number | null;
  /** 涨到该价格及以上时提醒（price >= high） */
  high: number | null;
}

export interface TargetRange extends TargetBounds {
  enabled: boolean;
}

export type TriggerSide = 'below' | 'above';
export type PositionState = 'watching' | 'below' | 'above' | 'unset';

export const ALERT_COOLDOWN_MS = 60 * 1000;

export function normalizeRange(range: TargetBounds | null | undefined): TargetBounds | null {
  if (!range) return null;
  const low = isPositive(range.low) ? range.low : null;
  const high = isPositive(range.high) ? range.high : null;
  if (low === null && high === null) return null;
  if (low !== null && high !== null && low > high) {
    return { low: high, high: low };
  }
  return { low, high };
}

/** 判断现价是否触达任一方向的提醒阈值：≤ 跌破价 或 ≥ 涨破价 */
export function matchTriggerSide(bounds: TargetBounds, price: number): TriggerSide | null {
  if (!Number.isFinite(price)) return null;
  if (bounds.low !== null && price <= bounds.low) return 'below';
  if (bounds.high !== null && price >= bounds.high) return 'above';
  return null;
}

/** 现价是否处于已触发状态（触达跌破价或涨破价） */
export function isTriggered(bounds: TargetBounds, price: number): boolean {
  return matchTriggerSide(bounds, price) !== null;
}

export function positionState(bounds: TargetBounds | null, price: number): PositionState {
  if (!bounds) return 'unset';
  if (!Number.isFinite(price)) return 'unset';
  const hit = matchTriggerSide(bounds, price);
  if (hit) return hit;
  return 'watching';
}

export function shouldTrigger(params: {
  bounds: TargetBounds;
  price: number;
  wasTriggered: boolean;
  lastTriggeredAt: number;
  now: number;
  cooldownMs?: number;
}): boolean {
  const { bounds, price, wasTriggered, lastTriggeredAt, now } = params;
  const cooldown = params.cooldownMs ?? ALERT_COOLDOWN_MS;
  if (!isTriggered(bounds, price)) return false;
  if (wasTriggered) return false;
  return now - lastTriggeredAt >= cooldown;
}

type BoundsParseResult =
  | { ok: true; low: number | null; high: number | null }
  | { ok: false; error: string };

export function parseBounds(lowRaw: string, highRaw: string): BoundsParseResult {
  const low = parsePriceInput(lowRaw);
  if (!low.ok) return { ok: false, error: '跌破提醒价格式不正确' };
  const high = parsePriceInput(highRaw);
  if (!high.ok) return { ok: false, error: '涨破提醒价格式不正确' };
  if (low.value !== null && high.value !== null && low.value >= high.value) {
    return { ok: false, error: '跌破提醒价应低于涨破提醒价' };
  }
  return { ok: true, low: low.value, high: high.value };
}

function parsePriceInput(raw: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim().replaceAll(',', '').replaceAll('，', '');
  if (trimmed === '') return { ok: true, value: null };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0 || value >= 1_000_000) return { ok: false };
  return { ok: true, value: Math.round(value * 100) / 100 };
}

function isPositive(value: number | null): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
