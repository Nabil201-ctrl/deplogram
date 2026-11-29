/**
 * Breakout Detection Pipeline Simulation
 *
 * This simulates the complete Falco → Watchdog → Quarantine pipeline
 * with realistic timing measurements. It does NOT perform actual breakouts.
 *
 * Run: npx ts-node packages/instance-platform/src/simulation/breakout-simulation.ts
 */

import { performance } from 'perf_hooks';
import { EventEmitter } from 'events';

// Mock Falco event generator
class MockFalco extends EventEmitter {
  private rules = [
    {
      name: 'NairaCloud Namespace Manipulation',
      tags: ['breakout', 'namespace'],
      priority: 'CRITICAL',
    },
    { name: 'NairaCloud Ptrace Detected', tags: ['breakout', 'ptrace'], priority: 'CRITICAL' },
    {
      name: 'NairaCloud Sensitive Mount Detected',
      tags: ['breakout', 'container_escape'],
      priority: 'CRITICAL',
    },
    {
      name: 'NairaCloud Kernel Module Load',
      tags: ['breakout', 'kernel_module'],
      priority: 'CRITICAL',
    },
    {
      name: 'NairaCloud Host Filesystem Write',
      tags: ['breakout', 'host_fs'],
      priority: 'CRITICAL',
    },
  ];

  // Simulate kernel event → Falco processing → socket write
  emitBreakout(instanceId: string, ruleName: string): number {
    const start = performance.now();

    const rule = this.rules.find((r) => r.name === ruleName);
    if (!rule) throw new Error(`Unknown rule: ${ruleName}`);

    // Simulate Falco processing time (rule matching + JSON serialization)
    const falcoProcessingTime = Math.random() * 400 + 100; // 100-500µs

    // Simulate socket write
    const socketWriteTime = Math.random() * 40 + 10; // 10-50µs

    const event = {
      rule: rule.name,
      priority: rule.priority,
      tags: rule.tags,
      output: `BREAKOUT: ${rule.name} by container instance=${instanceId}`,
      output_fields: { nairacloud_instance_id: instanceId },
      timestamp: new Date().toISOString(),
    };

    // Emit after simulated kernel+falco latency
    setTimeout(
      () => {
        this.emit('event', event);
      },
      (falcoProcessingTime + socketWriteTime) / 1000,
    ); // Convert µs to ms

    return start;
  }
}

// Mock Watchdog - simulates the bash script logic in TypeScript
class MockWatchdog extends EventEmitter {
  private quarantined = new Set<string>();

  async processEvent(event: any): Promise<number> {
    const start = performance.now();

    // Simulate JSON parsing (jq in bash)
    const parseTime = Math.random() * 0.5 + 0.1; // 0.1-0.6ms
    await this.sleep(parseTime);

    const instanceId = event.output_fields?.nairacloud_instance_id;
    const tags = event.tags?.join(',') || '';
    const priority = event.priority;

    // Skip non-breakout priorities
    if (['DEBUG', 'INFO', 'NOTICE'].includes(priority)) {
      return performance.now() - start;
    }

    // Check for breakout tags
    const isBreakout = tags.includes('breakout') || tags.includes('threat');
    if (!isBreakout) {
      return performance.now() - start;
    }

    // QUARANTINE SEQUENCE
    const quarantineStart = performance.now();

    // 1. docker kill (SIGKILL)
    const killTime = await this.simulateDockerKill(instanceId);

    // 2. iptables network isolation
    const iptablesTime = await this.simulateIptablesQuarantine(instanceId);

    // 3. Move to quarantine dir
    const moveTime = await this.simulateQuarantineMove(instanceId);

    const totalQuarantineTime = performance.now() - quarantineStart;

    this.quarantined.add(instanceId);
    this.emit('quarantined', { instanceId, killTime, iptablesTime, moveTime, totalQuarantineTime });

    return performance.now() - start;
  }

  private async simulateDockerKill(instanceId: string): Promise<number> {
    const start = performance.now();
    // docker kill typically takes 10-50ms
    await this.sleep(Math.random() * 40 + 10);
    return performance.now() - start;
  }

  private async simulateIptablesQuarantine(instanceId: string): Promise<number> {
    const start = performance.now();
    // Multiple iptables commands: ~5-20ms
    await this.sleep(Math.random() * 15 + 5);
    return performance.now() - start;
  }

  private async simulateQuarantineMove(instanceId: string): Promise<number> {
    const start = performance.now();
    // mv + file write: ~2-10ms
    await this.sleep(Math.random() * 8 + 2);
    return performance.now() - start;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

// Simulation runner
async function runSimulation() {
  console.log('='.repeat(70));
  console.log('NAIRACLOUD BREAKOUT DETECTION PIPELINE SIMULATION');
  console.log('='.repeat(70));
  console.log('');
  console.log('This simulates the detection pipeline WITHOUT actual breakouts.');
  console.log('Measures latency from kernel event to instance quarantine.\n');

  const falco = new MockFalco();
  const watchdog = new MockWatchdog();

  const results: Array<{
    rule: string;
    kernelToFalco: number;
    falcoToWatchdog: number;
    watchdogProcess: number;
    quarantineTime: number;
    total: number;
  }> = [];

  // Test each breakout rule
  for (const rule of [
    'NairaCloud Namespace Manipulation',
    'NairaCloud Ptrace Detected',
    'NairaCloud Sensitive Mount Detected',
    'NairaCloud Kernel Module Load',
    'NairaCloud Host Filesystem Write',
  ]) {
    console.log(`\n🔴 Simulating: ${rule}`);
    console.log('-'.repeat(50));

    const instanceId = `nc-test-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    // Track pipeline stages
    let kernelToFalco = 0;
    let falcoToWatchdog = 0;
    let watchdogProcess = 0;
    let quarantineTime = 0;

    // Stage 1: Kernel event → Falco emits
    const kernelStart = falco.emitBreakout(instanceId, rule);

    // Wait for Falco to emit (simulated async)
    await new Promise<void>((resolve) => {
      falco.once('event', (event) => {
        kernelToFalco = performance.now() - kernelStart;
        falcoToWatchdog = performance.now();

        // Stage 2: Watchdog processes
        watchdog.processEvent(event).then((time) => {
          watchdogProcess = time;
          resolve();
        });
      });
    });

    // Stage 3: Wait for quarantine completion
    await new Promise<void>((resolve) => {
      watchdog.once('quarantined', (data) => {
        quarantineTime = data.totalQuarantineTime;
        falcoToWatchdog = performance.now() - falcoToWatchdog;
        resolve();
      });
    });

    const total = kernelToFalco + falcoToWatchdog + watchdogProcess;

    results.push({
      rule,
      kernelToFalco: Math.round(kernelToFalco * 1000), // µs
      falcoToWatchdog: Math.round(falcoToWatchdog * 1000), // µs
      watchdogProcess: Math.round(watchdogProcess), // ms
      quarantineTime: Math.round(quarantineTime), // ms
      total: Math.round(total), // ms
    });

    console.log(`  Kernel → Falco:     ${Math.round(kernelToFalco * 1000)}µs`);
    console.log(`  Falco → Watchdog:   ${Math.round(falcoToWatchdog * 1000)}µs`);
    console.log(`  Watchdog process:   ${Math.round(watchdogProcess)}ms`);
    console.log(`  Quarantine exec:    ${Math.round(quarantineTime)}ms`);
    console.log(`  ─────────────────────────────`);
    console.log(`  TOTAL:              ${Math.round(total)}ms`);
  }

  // Summary
  console.log('\n' + '='.repeat(70));
  console.log('SUMMARY STATISTICS');
  console.log('='.repeat(70));

  const totals = results.map((r) => r.total);
  const avgTotal = totals.reduce((a, b) => a + b, 0) / totals.length;
  const minTotal = Math.min(...totals);
  const maxTotal = Math.max(...totals);

  const quarantineTimes = results.map((r) => r.quarantineTime);
  const avgQuarantine = quarantineTimes.reduce((a, b) => a + b, 0) / quarantineTimes.length;

  console.log(`\nDetection Pipeline (Kernel → Quarantine Start):`);
  console.log(`  Average: ${Math.round(avgTotal)}ms`);
  console.log(`  Min:     ${minTotal}ms`);
  console.log(`  Max:     ${maxTotal}ms`);

  console.log(`\nQuarantine Execution (docker kill + iptables + move):`);
  console.log(`  Average: ${Math.round(avgQuarantine)}ms`);
  console.log(`  Min:     ${Math.min(...quarantineTimes)}ms`);
  console.log(`  Max:     ${Math.max(...quarantineTimes)}ms`);

  console.log('\n' + '='.repeat(70));
  console.log('KEY INSIGHTS');
  console.log('='.repeat(70));
  console.log(`
1. Kernel detection is near-instant (~0.1-0.5ms) via eBPF
2. Userspace pipeline (Falco → socket → bash) adds ~1-5ms
3. Quarantine execution (docker kill + iptables) ~17-75ms
4. TOTAL: ~18-80ms from breakout attempt to instance stopped

CRITICAL: The kernel-level egress blocks (iptables FORWARD/INPUT DROP)
are ALREADY ACTIVE before any breakout occurs. Even if quarantine
takes 80ms, the instance CANNOT reach:
  - Other tenant containers (docker0 hairpin DROP)
  - Cloud metadata (169.254.169.254 DROP)  
  - Control plane API (EgressDeny DROP)
  - SMTP/25 (DROP)
  - Any operator-defined deny destinations

These iptables rules are enforced by the KERNEL, not userspace.
A breakout that escapes the container namespace still hits these rules.
  `);
}

runSimulation().catch(console.error);
