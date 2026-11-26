import fs from 'node:fs';
import path from 'node:path';
import {
  createEmptyBankIntradayRecord,
  getBeijingDateKey,
  normalizeBankIntradayRecord,
  type BankIntradayRecord,
} from '../shared/intraday.js';
import { HISTORY_MAX_POINTS } from './config.js';

const FILE_PREFIX = 'intraday-bank-';
const FILE_RE = /^intraday-bank-(\d{4}-\d{2}-\d{2})\.json(?:\.tmp)?$/;

export function getDefaultIntradayCacheDir(): string {
  return process.env.INTRADAY_CACHE_DIR
    ? path.resolve(process.env.INTRADAY_CACHE_DIR)
    : path.resolve(process.cwd(), '.cache');
}

function filePathFor(dateKey: string, dir: string): string {
  return path.join(dir, `${FILE_PREFIX}${dateKey}.json`);
}

/** 自动清理缓存目录下所有非当日的银行积存金分时文件及遗留临时文件 */
export function cleanupNonTodayBankFiles(
  todayKey: string,
  dir = getDefaultIntradayCacheDir(),
): void {
  try {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir);
    const keepName = `${FILE_PREFIX}${todayKey}.json`;
    for (const name of entries) {
      if (!FILE_RE.test(name)) continue;
      if (name === keepName) continue;
      try {
        fs.unlinkSync(path.join(dir, name));
      } catch {
        // 忽略单个文件删除失败
      }
    }
  } catch {
    // 忽略目录不可读异常
  }
}

/** 读取北京时间当日的银行积存金分时缓存，并自动清理非当日旧文件 */
export function loadTodayBankIntraday(
  now = Date.now(),
  max = HISTORY_MAX_POINTS,
  dir = getDefaultIntradayCacheDir(),
): BankIntradayRecord {
  const todayKey = getBeijingDateKey(now);
  cleanupNonTodayBankFiles(todayKey, dir);

  const target = filePathFor(todayKey, dir);
  try {
    if (!fs.existsSync(target)) return createEmptyBankIntradayRecord(todayKey);
    const raw = fs.readFileSync(target, 'utf-8');
    const parsed = normalizeBankIntradayRecord(JSON.parse(raw), todayKey, max);
    if (parsed) return parsed;
    // 文件内容非当日或损坏时自动清理
    fs.unlinkSync(target);
  } catch {
    // 读取失败时回退为空记录，不影响服务启动
  }
  return createEmptyBankIntradayRecord(todayKey);
}

/** 原子写入当日银行积存金分时缓存，并在跨日时清理旧文件 */
export function saveTodayBankIntraday(
  record: BankIntradayRecord,
  dir = getDefaultIntradayCacheDir(),
): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
    cleanupNonTodayBankFiles(record.date, dir);
    const target = filePathFor(record.date, dir);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record), 'utf-8');
    fs.renameSync(tmp, target);
  } catch {
    // 磁盘落盘仅作缓存补强，失败不阻断行情服务
  }
}
