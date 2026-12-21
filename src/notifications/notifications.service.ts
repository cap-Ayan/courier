import { BadRequestException, Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { DeliveryLog, REDIS } from '../core/delivery-log';
import { EXCHANGE, RabbitService } from '../core/rabbit.service';
import { CHANNELS, type Channel, type Job } from './job';
import { ADDRESS_FIELD, SendNotificationDto } from './send-notification.dto';

const IDEMPOTENCY_TTL_SECONDS = 24 * 3600;

/** Picks the channels to use and checks each has a recipient. */
export function resolveChannels(dto: SendNotificationDto): Channel[] {
  const channels = dto.channels ?? CHANNELS.filter((c) => dto.to[ADDRESS_FIELD[c]]);
  if (!channels.length) throw new BadRequestException('Give at least one recipient: to.email, to.phone or to.deviceToken.');
  const missing = channels.filter((c) => !dto.to[ADDRESS_FIELD[c]]);
  if (missing.length) {
    throw new BadRequestException(missing.map((c) => `channel "${c}" needs to.${ADDRESS_FIELD[c]}`).join('; '));
  }
  return channels;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly rabbit: RabbitService,
    private readonly log: DeliveryLog,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Accepts a notification and queues one job per channel. Same Idempotency-Key within 24h → same notification. */
  async send(dto: SendNotificationDto, idempotencyKey?: string) {
    const channels = resolveChannels(dto);
    const id = randomUUID();
    const idemKey = idempotencyKey && `courier:idem:${idempotencyKey}`;
    if (idemKey) {
      const claimed = await this.redis.set(idemKey, id, 'EX', IDEMPOTENCY_TTL_SECONDS, 'NX');
      if (!claimed) return { id: (await this.redis.get(idemKey))!, duplicate: true };
    }

    await this.log.create(id, channels, dto);
    try {
      for (const channel of channels) {
        const job: Job = { id, channel, to: dto.to[ADDRESS_FIELD[channel]]!, subject: dto.subject, message: dto.message, attempt: 1 };
        await this.rabbit.publish(EXCHANGE, channel, job);
      }
    } catch (err) {
      this.logger.error(`Could not queue ${id}: ${(err as Error).message}`);
      await Promise.all(channels.map((c) => this.log.record(id, c, 0, 'failed', 'queue unavailable')));
      if (idemKey) await this.redis.del(idemKey); // let the client retry with the same key
      throw new ServiceUnavailableException('The message queue is unavailable. Try again shortly.');
    }
    return { id, channels };
  }
}
