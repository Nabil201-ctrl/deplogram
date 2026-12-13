import { InstanceModel, UsageMetricModel } from '@nairacloud/mongoose';

const SAMPLE_GAP_MS = 5 * 60 * 1000;

interface InstanceWindow {
  id: string;
  start: number;
  end: number;
  createdInPeriod: boolean;
}

interface CounterSample {
  instanceId: string;
  timestamp: Date;
  networkOutBytes?: number;
  networkCounterId?: string;
}

export async function sumWorkspaceEgress(
  windows: InstanceWindow[],
  samples: AsyncIterable<CounterSample>,
) {
  const states = new Map(windows.map((window) => [window.id, {
    window,
    previous: null as { at: number; bytes: number; counter: string } | null,
    measured: false,
    complete: true,
  }]));
  let bytes = 0;
  for await (const sample of samples) {
    const state = states.get(sample.instanceId);
    const at = sample.timestamp.getTime();
    const current = sample.networkOutBytes;
    const counter = sample.networkCounterId;
    if (!state || typeof current !== 'number' || !Number.isSafeInteger(current) || current < 0 || !counter) continue;
    const { window, previous } = state;
    if (at > window.end || (previous && at <= previous.at)) continue;
    state.previous = { at, bytes: current, counter };
    if (at < window.start) continue;
    state.measured = true;
    if (!previous) {
      if (window.createdInPeriod && at - window.start <= SAMPLE_GAP_MS) bytes += current;
      else state.complete = false;
      continue;
    }

    const elapsed = at - previous.at;
    const reset = previous.counter !== counter || current < previous.bytes;
    if (reset && (elapsed > SAMPLE_GAP_MS || previous.at < window.start)) state.complete = false;
    const delta = reset ? current : current - previous.bytes;
    // Sampled counters can straddle the month boundary. Prorate that interval.
    const fraction = (at - Math.max(previous.at, window.start)) / elapsed;
    bytes += delta * fraction;
  }
  const values = [...states.values()];
  return {
    bytes: Math.round(bytes),
    measuredInstances: values.filter((state) => state.measured).length,
    complete: values.every((state) =>
      state.measured && state.complete && state.previous && state.window.end - state.previous.at <= SAMPLE_GAP_MS,
    ),
  };
}

export async function monthlyWorkspaceEgress(scope: Record<string, unknown>, now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const instances = await InstanceModel.find({
    ...scope,
    createdAt: { $lte: now },
    $and: [{ $or: [{ deletedAt: null }, { deletedAt: { $gte: start } }] }],
  }).select({ _id: 1, createdAt: 1, deletedAt: 1 }).lean();
  const windows = instances.map((instance) => ({
    id: String(instance._id),
    start: Math.max(start.getTime(), instance.createdAt.getTime()),
    end: Math.min(now.getTime(), instance.deletedAt?.getTime() ?? now.getTime()),
    createdInPeriod: instance.createdAt >= start,
  }));
  const samples = UsageMetricModel.find({
    instanceId: { $in: windows.map((window) => window.id) },
    timestamp: { $gte: new Date(start.getTime() - SAMPLE_GAP_MS), $lte: now },
    networkOutBytes: { $exists: true },
  })
    .select({ instanceId: 1, timestamp: 1, networkOutBytes: 1, networkCounterId: 1, _id: 0 })
    .sort({ instanceId: 1, timestamp: 1 })
    .lean<CounterSample[]>()
    .cursor();
  return { periodStart: start.toISOString(), ...await sumWorkspaceEgress(windows, samples) };
}
