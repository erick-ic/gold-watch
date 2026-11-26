import { useEffect, useState } from 'react';
import type { InstrumentMeta } from '../../shared/instruments';
import type { MarketSession, Quote } from '../../shared/types';
import {
  normalizeRange,
  parseBounds,
  positionState,
  type TargetRange,
} from '../lib/alerts';
import { formatPercent, formatPrice, formatRangeLabel, formatSigned } from '../lib/format';
import { BellIcon, RefreshIcon } from './Icons';
import { Switch } from './Switch';

interface TargetPanelProps {
  meta: InstrumentMeta;
  quote: Quote | undefined;
  session: MarketSession | undefined;
  target: TargetRange;
  onChange: (next: TargetRange) => void;
  onStartMonitoring: (next: TargetRange) => void;
  onTest: () => void;
}

const PRESET_OFFSETS = [
  { label: '±0.5%', factor: 0.005 },
  { label: '±1%', factor: 0.01 },
  { label: '±2%', factor: 0.02 },
] as const;

export function TargetPanel({
  meta,
  quote,
  session,
  target,
  onChange,
  onStartMonitoring,
  onTest,
}: TargetPanelProps) {
  const [lowDraft, setLowDraft] = useState(() => formatDraft(target.low, meta.decimals));
  const [highDraft, setHighDraft] = useState(() => formatDraft(target.high, meta.decimals));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLowDraft(formatDraft(target.low, meta.decimals));
    setHighDraft(formatDraft(target.high, meta.decimals));
    setError(null);
  }, [meta.id, meta.decimals, target.low, target.high]);

  const bounds = normalizeRange(target);
  const hasBounds = bounds !== null;
  const price = quote?.price ?? null;
  const state = bounds && price !== null ? positionState(bounds, price) : 'unset';

  // 实时解析当前草稿，给用户一句自然语言确认，避免填反
  const draftParsed = parseBounds(lowDraft, highDraft);
  const previewBounds =
    draftParsed.ok && (draftParsed.low !== null || draftParsed.high !== null)
      ? { low: draftParsed.low, high: draftParsed.high }
      : null;

  function commit(): void {
    const parsed = parseBounds(lowDraft, highDraft);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setError(null);
    const hasAny = parsed.low !== null || parsed.high !== null;
    onChange({
      low: parsed.low,
      high: parsed.high,
      enabled: hasAny ? target.enabled : false,
    });
  }

  function resetDrafts(): void {
    setLowDraft(formatDraft(target.low, meta.decimals));
    setHighDraft(formatDraft(target.high, meta.decimals));
    setError(null);
  }

  function fillAroundPrice(factor: number): void {
    if (price === null) return;
    const low = roundTo(price * (1 - factor), meta.decimals);
    const high = roundTo(price * (1 + factor), meta.decimals);
    setLowDraft(low.toFixed(meta.decimals));
    setHighDraft(high.toFixed(meta.decimals));
    setError(null);
    onChange({ low, high, enabled: true });
  }

  function clearTarget(): void {
    setLowDraft('');
    setHighDraft('');
    setError(null);
    onChange({ low: null, high: null, enabled: false });
  }

  function startMonitoring(): void {
    const parsed = parseBounds(lowDraft, highDraft);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    if (parsed.low === null && parsed.high === null) {
      setError('请至少填写一个提醒价');
      return;
    }
    setError(null);
    onStartMonitoring({ low: parsed.low, high: parsed.high, enabled: true });
  }

  const currencySymbol = meta.currency === 'USD' ? '$' : '¥';
  const pillLabel =
    state === 'watching'
      ? '监控中'
      : state === 'below'
        ? '已跌破'
        : state === 'above'
          ? '已涨破'
          : '未设置';

  let statusTitle = '尚未设置提醒价';
  let statusDetail = '填写「跌到以下」或「涨到以上」后即可开启提醒。';
  if (price === null) {
    statusTitle = '等待行情数据';
    statusDetail = '行情连接成功后自动开始监测。';
  } else if (state === 'watching' && bounds) {
    statusTitle = '价格在正常范围内';
    const parts: string[] = [];
    if (bounds.low !== null) {
      const diff = bounds.low - price;
      parts.push(
        `距跌破 ${formatPrice(bounds.low, meta.decimals)} 还差 ${formatSigned(diff, meta.decimals)}（${formatPercent((diff / price) * 100)}）`,
      );
    }
    if (bounds.high !== null) {
      const diff = bounds.high - price;
      parts.push(
        `距涨破 ${formatPrice(bounds.high, meta.decimals)} 还差 ${formatSigned(diff, meta.decimals)}（${formatPercent((diff / price) * 100)}）`,
      );
    }
    statusDetail = parts.join(' · ');
  } else if (state === 'below' && bounds && bounds.low !== null) {
    statusTitle = '已触达跌破提醒价';
    statusDetail = target.enabled
      ? `现价 ${formatPrice(price, meta.decimals)} ≤ ${formatPrice(bounds.low, meta.decimals)}；回升后再次跌破会提醒，或点击「重新开始监控」立即重新判断。`
      : `现价已 ≤ ${formatPrice(bounds.low, meta.decimals)}，开启提醒后再次跌破时将提示。`;
  } else if (state === 'above' && bounds && bounds.high !== null) {
    statusTitle = '已触达涨破提醒价';
    statusDetail = target.enabled
      ? `现价 ${formatPrice(price, meta.decimals)} ≥ ${formatPrice(bounds.high, meta.decimals)}；回落后再次涨破会提醒，或点击「重新开始监控」立即重新判断。`
      : `现价已 ≥ ${formatPrice(bounds.high, meta.decimals)}，开启提醒后再次涨破时将提示。`;
  }

  const switchHint = target.enabled
    ? bounds
      ? `条件：${formatRangeLabel(bounds.low, bounds.high, meta.decimals)}`
      : '正在监测'
    : hasBounds
      ? '提醒价已保存，开启后开始监测'
      : '请先填写提醒价';

  return (
    <section className="panel target-panel" aria-labelledby="target-title">
      <header className="panel-head">
        <div>
          <h2 id="target-title">到价提醒</h2>
          <p className="panel-sub">
            {meta.name} · {meta.symbol}
          </p>
        </div>
        <span className="target-pill" data-state={state}>
          {pillLabel}
        </span>
      </header>

      <p className="panel-hint">
        跌破左侧价格或涨破右侧价格时触发提醒，同一条件 1 分钟内不重复提醒；休市或行情延迟时不提醒。
      </p>

      {session && session.phase !== 'open' && (
        <p className="target-session" data-phase={session.phase}>
          <span className="target-session__dot" aria-hidden="true" />
          <span>
            <strong>{session.label}</strong> · {session.detail}。休市期间显示最后成交价且不触发提醒，恢复交易后继续监测。
          </span>
        </p>
      )}

      <div className="target-fields">
        <label className="target-field">
          <span className="target-label">跌到以下提醒（≤）</span>
          <span className="field">
            <span className="field-prefix" aria-hidden="true">
              {currencySymbol}
            </span>
            <input
              className="field-input"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              enterKeyHint="done"
              placeholder="不限制"
              value={lowDraft}
              aria-label={`${meta.name}跌到以下提醒价，单位${meta.unitLabel}`}
              onChange={(event) => {
                setLowDraft(event.target.value);
                setError(null);
              }}
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commit();
                } else if (event.key === 'Escape') {
                  resetDrafts();
                }
              }}
            />
            <span className="field-suffix">{meta.currency === 'USD' ? '美元' : '元'}</span>
          </span>
        </label>

        <label className="target-field">
          <span className="target-label">涨到以上提醒（≥）</span>
          <span className="field">
            <span className="field-prefix" aria-hidden="true">
              {currencySymbol}
            </span>
            <input
              className="field-input"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              enterKeyHint="done"
              placeholder="不限制"
              value={highDraft}
              aria-label={`${meta.name}涨到以上提醒价，单位${meta.unitLabel}`}
              onChange={(event) => {
                setHighDraft(event.target.value);
                setError(null);
              }}
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commit();
                } else if (event.key === 'Escape') {
                  resetDrafts();
                }
              }}
            />
            <span className="field-suffix">{meta.currency === 'USD' ? '美元' : '元'}</span>
          </span>
        </label>
      </div>

      {error ? (
        <p className="field-message field-message--error" role="alert">
          {error}
        </p>
      ) : previewBounds ? (
        <p className="field-message">
          现价 {formatRangeLabel(previewBounds.low, previewBounds.high, meta.decimals)} 时提醒，按回车或移出保存。
        </p>
      ) : (
        <p className="field-message">可只填一边或两边都填，留空表示不监控该方向。</p>
      )}

      <div className="target-tools">
        {PRESET_OFFSETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            className="text-button"
            onClick={() => fillAroundPrice(preset.factor)}
            disabled={price === null}
          >
            现价 {preset.label}
          </button>
        ))}
        <button
          type="button"
          className="text-button text-button--muted"
          onClick={clearTarget}
          disabled={!hasBounds && !target.enabled}
        >
          清除
        </button>
      </div>

      <div className="switch-row">
        <div className="switch-copy">
          <strong>启用提醒</strong>
          <span>{switchHint}</span>
        </div>
        <Switch
          checked={target.enabled}
          disabled={!hasBounds}
          label={`启用${meta.name}到价提醒`}
          onChange={(checked) => onChange({ ...target, enabled: checked })}
        />
      </div>

      <div className="target-status" data-state={state}>
        <span className="target-status__dot" aria-hidden="true" />
        <div>
          <strong>{statusTitle}</strong>
          <span>{statusDetail}</span>
        </div>
      </div>

      <p className="target-channels">页内提示始终开启，提示音与系统通知可在设置中调整。</p>

      <div className="target-actions">
        <button
          type="button"
          className="button button--primary"
          onClick={startMonitoring}
          title="清除上一周期的提醒状态，按当前提醒价和现价重新开始监控"
        >
          <RefreshIcon size={16} />
          {target.enabled ? '重新开始监控' : '开始监控'}
        </button>
        <button type="button" className="button button--secondary" onClick={onTest}>
          <BellIcon size={16} />
          测试提醒
        </button>
      </div>
      <p className="target-start-note">
        开始监控会清除上一周期状态；交易时段内若现价已触达提醒价，会立即提醒一次。
      </p>
    </section>
  );
}

function formatDraft(value: number | null, decimals: number): string {
  return value === null ? '' : value.toFixed(decimals);
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
