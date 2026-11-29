import { Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { injectRedis } from '../redis/redis.module';

export const WS_CHANNEL = 'nc:ws';

export type RealtimeMessage = {
  event: string;
  data: unknown;
  room?: string;
};

export type ProbeProgressData = {
  /** SSH host (IP or hostname) the session is talking to. */
  nodeId: string;
  /** Database id, set once the node row exists (onboard). Probe-only runs omit this. */
  nodeDbId?: string;
  nodeName?: string;
  step: string;
  cmd?: string;
  out?: string;
  code?: number;
  /** Keystrokes the agent wrote into the SSH session (never a password). */
  aiInput?: string;
  aiReason?: string;
  aiSource?: 'groq' | 'pattern';
  timestamp: string;
};

@Injectable()
export class RealtimePublisher {
  private readonly logger = new Logger(RealtimePublisher.name);

  constructor(@injectRedis() private readonly redis: Redis) {}

  async emit(event: string, data: unknown, room?: string): Promise<void> {
    const payload = { event, data, room };
    await this.redis.publish(WS_CHANNEL, JSON.stringify(payload));
    this.logger.debug(`published ${event} room=${room ?? '*'}`);
  }

  instanceStatus(instanceId: string, userId: string, status: string): Promise<void> {
    return this.emit('instance.status.changed', { instanceId, status }, `user:${userId}`);
  }

  provisioningProgress(instanceId: string, userId: string, step: string): Promise<void> {
    return this.emit('instance.provisioning.progress', { instanceId, step }, `user:${userId}`);
  }

  probeProgress(data: ProbeProgressData): Promise<void> {
    return this.emit('node.probe.progress', data, 'admin');
  }

  nodeStatus(nodeId: string, status: string): Promise<void> {
    return this.emit('node.status.changed', { nodeId, status }, 'admin');
  }

  alert(userId: string | 'admin', alert: unknown): Promise<void> {
    const room = userId === 'admin' ? 'admin' : `user:${userId}`;
    return this.emit('alert.new', { alert }, room);
  }
}
