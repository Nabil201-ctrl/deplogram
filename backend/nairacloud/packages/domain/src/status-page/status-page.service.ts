import { Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_KEYS, STATUS_CACHE_TTL_SECONDS } from '@nairacloud/common';
import { IncidentModel, InstanceModel, NodeModel, UserModel } from '@nairacloud/mongoose';
import { injectRedis } from '../redis/redis.module';

@Injectable()
export class StatusPageService {
  constructor(@injectRedis() private readonly redis: Redis) {}

  async publicStatus() {
    const cached = await this.redis.get(REDIS_KEYS.statusPage);
    if (cached) return JSON.parse(cached);
    const [nodes, incidents] = await Promise.all([
      NodeModel.find(),
      IncidentModel.find({ status: { $ne: 'resolved' } }).sort({ startedAt: -1 }),
    ]);
    const computeOk = nodes.some((n) => n.status === 'ONLINE');
    const payload = {
      overall: incidents.length === 0 && computeOk ? 'operational' : 'degraded',
      components: {
        'control-plane': 'operational',
        api: 'operational',
        payments: 'operational',
        compute: computeOk ? 'operational' : 'major_outage',
        networking: computeOk ? 'operational' : 'degraded',
        dashboard: 'operational',
      },
      openIncidents: incidents,
      generatedAt: new Date().toISOString(),
    };
    await this.redis.set(
      REDIS_KEYS.statusPage,
      JSON.stringify(payload),
      'EX',
      STATUS_CACHE_TTL_SECONDS,
    );
    return payload;
  }

  incidents() {
    return IncidentModel.find().sort({ startedAt: -1 }).limit(50);
  }

  async stats() {
    const cached = await this.redis.get(REDIS_KEYS.publicStats);
    if (cached) return JSON.parse(cached);
    const [activeInstances, customers, nodes] = await Promise.all([
      InstanceModel.countDocuments({ status: 'RUNNING' }),
      UserModel.countDocuments({ role: 'CUSTOMER', status: 'ACTIVE' }),
      NodeModel.countDocuments({ status: 'ONLINE' }),
    ]);
    const payload = { activeInstances, customers, onlineNodes: nodes };
    await this.redis.set(
      REDIS_KEYS.publicStats,
      JSON.stringify(payload),
      'EX',
      STATUS_CACHE_TTL_SECONDS,
    );
    return payload;
  }

  createIncident(dto: { title: string; component: string; status: string; message?: string }) {
    return IncidentModel.create(dto);
  }

  async patchIncident(id: string, dto: { status?: string; message?: string; title?: string }) {
    const data: Record<string, unknown> = { ...dto };
    if (dto.status === 'resolved') data.resolvedAt = new Date();
    await IncidentModel.updateOne({ _id: id }, { $set: data });
    return IncidentModel.findOne({ _id: id });
  }
}
