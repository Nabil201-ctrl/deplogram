import { describe, expect, it, vi } from 'vitest';

import { MongoDatabase } from './mongo-database.js';

describe('MongoDB CodePad metrics', () => {
  it('uses the run sample ID as the insertion key so repeated deliveries are safe', async () => {
    const database = new MongoDatabase();
    const updateOne = vi.fn().mockResolvedValue({});
    vi.spyOn(database as unknown as { collection: (name: string) => unknown }, 'collection').mockReturnValue({ updateOne });

    const at = '2026-12-12T12:01:00.000Z';
    await database.recordCodePadSample('pad_1', 'run_1', 18, 30, at, 'run_1:1');

    expect(updateOne).toHaveBeenCalledExactlyOnceWith(
      { _id: 'run_1:1' },
      { $setOnInsert: { id: 'run_1:1', padId: 'pad_1', runId: 'run_1', source: 'pad-runtime', cpu: 18, memory: 30, at } },
      { upsert: true },
    );
  });

  it('queries only measured samples in the window and identifies empty buckets and the latest reading', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-12T12:02:30Z'));
    const database = new MongoDatabase();
    const last = '2026-12-12T12:01:01.000Z';
    const find = vi.fn().mockReturnValue({
      sort: vi.fn().mockReturnValue({
        toArray: vi.fn().mockResolvedValue([
          { at: '2026-12-12T12:01:00.000Z', cpu: 0, memory: 60 },
          { at: last, cpu: 40, memory: 100 },
        ]),
      }),
    });
    vi.spyOn(database as unknown as { collection: (name: string) => unknown }, 'collection').mockReturnValue({ find });
    try {
      const result = await database.getCodePadMetrics('pad_1', '1h');

      expect(find).toHaveBeenCalledExactlyOnceWith({
        padId: 'pad_1',
        source: 'pad-runtime',
        at: { $gte: '2026-12-12T11:02:30.000Z', $lt: '2026-12-12T12:02:30.000Z' },
      });
      expect(result.summary).toEqual({ avgCpu: 20, peakCpu: 40, avgMemory: 80, peakMemory: 100, sampleCount: 2 });
      expect(result.latest).toEqual({ t: last, cpu: 40, memory: 100 });
      expect(result.series.at(-1)).toEqual({ t: '2026-12-12T12:00:00.000Z', cpu: 20, memory: 80, samples: 2 });
      expect(result.series.at(-2)?.samples).toBe(0);
    } finally {
      clock.mockRestore();
    }
  });
});
