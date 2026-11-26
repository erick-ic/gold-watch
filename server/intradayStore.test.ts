import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getBeijingDayStartMs } from '../shared/intraday.js';
import {
  cleanupNonTodayBankFiles,
  loadTodayBankIntraday,
  saveTodayBankIntraday,
} from './intradayStore.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goldwatch-intraday-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('server/intradayStore', () => {
  it('persists today bank intraday data and removes non-today files automatically', () => {
    const dir = createTempDir();
    const today = '2026-11-26';
    const dayStart = getBeijingDayStartMs(today);
    const now = dayStart + 10 * 60 * 60 * 1000;

    // 预置昨日文件和遗留临时文件
    const yesterdayFile = path.join(dir, 'intraday-bank-2026-11-25.json');
    const strayTmpFile = path.join(dir, 'intraday-bank-2026-11-26.json.tmp');
    const unrelatedFile = path.join(dir, 'keep-me.txt');
    fs.writeFileSync(yesterdayFile, '{}', 'utf-8');
    fs.writeFileSync(strayTmpFile, '{}', 'utf-8');
    fs.writeFileSync(unrelatedFile, 'ok', 'utf-8');

    saveTodayBankIntraday(
      {
        date: today,
        updatedAt: now,
        series: {
          zsjcg: [{ t: now, p: 769.57 }],
          msjcg: [{ t: now, p: 769.87 }],
        },
      },
      dir,
    );

    expect(fs.existsSync(yesterdayFile)).toBe(false);
    expect(fs.existsSync(strayTmpFile)).toBe(false);
    expect(fs.existsSync(unrelatedFile)).toBe(true);

    const loaded = loadTodayBankIntraday(now, 900, dir);
    expect(loaded.date).toBe(today);
    expect(loaded.series.zsjcg).toEqual([{ t: now, p: 769.57 }]);
    expect(loaded.series.msjcg).toEqual([{ t: now, p: 769.87 }]);

    // 跨日后加载会自动清理前一天的文件
    const nextDayNow = dayStart + 25 * 60 * 60 * 1000;
    const nextDayLoaded = loadTodayBankIntraday(nextDayNow, 900, dir);
    expect(nextDayLoaded.date).toBe('2026-11-27');
    expect(nextDayLoaded.series.zsjcg).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'intraday-bank-2026-11-26.json'))).toBe(false);
  });

  it('cleans up non-today files safely when directory is empty or missing', () => {
    const missingDir = path.join(os.tmpdir(), 'goldwatch-nonexistent-dir-12345');
    expect(() => cleanupNonTodayBankFiles('2026-11-26', missingDir)).not.toThrow();
  });
});
