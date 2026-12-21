import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { Channel } from '../notifications/job';

export const REDIS = Symbol('REDIS');

export type Status = 'queued' | 'retrying' | 'delivered' | 'failed';
export interface LogEvent {
  at: string;
  channel?: Channel;
  attempt?: number;
  status: Status | 'accepted';
  detail?: string;
}

const TTL_SECONDS = 7 * 24 * 3600; // keep delivery logs for a week
const key = (id: string) => `courier:n:${id}`;
const logKey = (id: string) => `courier:n:${id}:log`;

/** Per-notification status and an append-only event log, in Redis. */
@Injectable()
export class DeliveryLog {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async create(id: string, channels: Channel[], request: unknown) {
    const fields: Record<string, string> = { request: JSON.stringify(request), createdAt: new Date().toISOString() };
    for (const c of channels) Object.assign(fields, { [`status:${c}`]: 'queued', [`attempts:${c}`]: '0' });
    const event: LogEvent = { at: fields.createdAt, status: 'accepted', detail: `channels: ${channels.join(', ')}` };
    await this.redis
      .multi()
      .hset(key(id), fields)
      .rpush(logKey(id), JSON.stringify(event))
      .expire(key(id), TTL_SECONDS)
      .expire(logKey(id), TTL_SECONDS)
      .exec();
  }

  async record(id: string, channel: Channel, attempt: number, status: Status, detail?: string) {
    const event: LogEvent = { at: new Date().toISOString(), channel, attempt, status, detail };
    await this.redis
      .multi()
      .hset(key(id), { [`status:${channel}`]: status, [`attempts:${channel}`]: String(attempt) })
      .rpush(logKey(id), JSON.stringify(event))
      .exec();
  }

  async isDelivered(id: string, channel: Channel): Promise<boolean> {
    return (await this.redis.hget(key(id), `status:${channel}`)) === 'delivered';
  }

  async get(id: string) {
    const [hash, log] = await Promise.all([this.redis.hgetall(key(id)), this.redis.lrange(logKey(id), 0, -1)]);
    if (!hash.createdAt) return null;
    const channels: Record<string, { status: Status; attempts: number }> = {};
    for (const [field, value] of Object.entries(hash)) {
      const [kind, channel] = field.split(':');
      if (kind === 'status' || kind === 'attempts') {
        channels[channel] ??= { status: 'queued', attempts: 0 };
        if (kind === 'status') channels[channel].status = value as Status;
        else channels[channel].attempts = Number(value);
      }
    }
    return { id, createdAt: hash.createdAt, channels, log: log.map((e) => JSON.parse(e) as LogEvent) };
  }
}
