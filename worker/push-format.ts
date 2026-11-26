import { INSTRUMENT_MAP, type InstrumentId } from '../shared/instruments';
import { alertTag } from '../shared/alertTag';

/**
 * 格式化到价推送通知
 * Worker 端独立实现，与前端 App.tsx 中的 formatRangeLabel / formatPrice 保持一致
 */
export function formatPushNotification(
  instrument: InstrumentId,
  price: number,
  bounds: { low: number | null; high: number | null },
  side?: 'below' | 'above',
): { title: string; body: string; tag: string } {
  const meta = INSTRUMENT_MAP[instrument];
  const decimals = meta.decimals;

  const priceStr = price.toFixed(decimals);
  const hitSide =
    side ??
    (bounds.low !== null && price <= bounds.low
      ? 'below'
      : bounds.high !== null && price >= bounds.high
        ? 'above'
        : undefined);
  const conditionStr = formatCondition(bounds, decimals, hitSide);

  const title =
    hitSide === 'below'
      ? '金价跌破提醒价'
      : hitSide === 'above'
        ? '金价涨破提醒价'
        : '金价触发到价提醒';
  const body = `${meta.name} ${priceStr} ${meta.unitLabel}，条件 ${conditionStr}`;
  const tag = alertTag(instrument);

  return { title, body, tag };
}

function formatCondition(
  bounds: { low: number | null; high: number | null },
  decimals: number,
  hitSide?: 'below' | 'above',
): string {
  if (hitSide === 'below' && bounds.low !== null) return `≤ ${bounds.low.toFixed(decimals)}`;
  if (hitSide === 'above' && bounds.high !== null) return `≥ ${bounds.high.toFixed(decimals)}`;
  if (bounds.low !== null && bounds.high !== null) {
    return `≤ ${bounds.low.toFixed(decimals)} 或 ≥ ${bounds.high.toFixed(decimals)}`;
  }
  if (bounds.low !== null) return `≤ ${bounds.low.toFixed(decimals)}`;
  if (bounds.high !== null) return `≥ ${bounds.high.toFixed(decimals)}`;
  return '';
}
