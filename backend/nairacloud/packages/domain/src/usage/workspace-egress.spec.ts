import { sumWorkspaceEgress } from './workspace-egress';

async function* samples(rows: [string, number, number, string][]) {
  for (const [instanceId, at, networkOutBytes, networkCounterId] of rows) {
    yield { instanceId, timestamp: new Date(at), networkOutBytes, networkCounterId };
  }
}

describe('workspace egress', () => {
  it('prorates the opening interval, handles resets and ignores unrelated instances', async () => {
    const windows = [{ id: 'a', start: 1000, end: 5000, createdInPeriod: false }];
    const result = await sumWorkspaceEgress(windows, samples([
      ['a', 500, 100, 'before'],
      ['a', 1500, 120, 'before'],
      ['a', 2500, 150, 'before'],
      ['other', 2500, 5000, 'other'],
      ['a', 3000, 200, 'after'],
      ['a', 4000, 220, 'after'],
    ]));
    expect(result).toEqual({ bytes: 260, measuredInstances: 1, complete: true });
  });

  it('keeps new instances, and flags missing historical coverage', async () => {
    const windows = [
      { id: 'new', start: 1000, end: 4000, createdInPeriod: true },
      { id: 'existing', start: 0, end: 4000, createdInPeriod: false },
      { id: 'missing', start: 0, end: 4000, createdInPeriod: false },
    ];
    const result = await sumWorkspaceEgress(windows, samples([
      ['existing', 1000, 20, 'stable'],
      ['existing', 4000, 35, 'stable'],
      ['new', 3000, 40, 'new'],
      ['new', 5000, 60, 'new'],
    ]));
    expect(result).toEqual({ bytes: 55, measuredInstances: 2, complete: false });
  });
});
