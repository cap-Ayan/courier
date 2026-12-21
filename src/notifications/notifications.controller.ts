import {
  BadRequestException, Body, Controller, Get, Headers, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Post, UseGuards,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { DeliveryLog, REDIS } from '../core/delivery-log';
import { RabbitService } from '../core/rabbit.service';
import { NotificationsService } from './notifications.service';
import { RateLimitGuard } from './rate-limit.guard';
import { SendNotificationDto } from './send-notification.dto';

@Controller()
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly log: DeliveryLog,
    private readonly rabbit: RabbitService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** 202: accepted and queued. Delivery happens in the worker; poll GET /notifications/:id for the result. */
  @Post('notifications')
  @HttpCode(202)
  @UseGuards(RateLimitGuard)
  async send(@Body() dto: SendNotificationDto, @Headers('idempotency-key') idempotencyKey?: string) {
    if (idempotencyKey !== undefined && !/^[\w.:-]{1,200}$/.test(idempotencyKey)) {
      throw new BadRequestException('Idempotency-Key must be 1–200 letters, digits, or . _ : -');
    }
    const result = await this.notifications.send(dto, idempotencyKey);
    return { ...result, statusUrl: `/notifications/${result.id}` };
  }

  @Get('notifications/:id')
  async get(@Param('id', new ParseUUIDPipe()) id: string) {
    const found = await this.log.get(id);
    if (!found) throw new NotFoundException('No notification with that id (logs are kept for 7 days).');
    return found;
  }

  @Get('health')
  async health() {
    const redis = await this.redis.ping().then(() => 'up', () => 'down');
    return { redis, rabbitmq: this.rabbit.connected ? 'up' : 'down' };
  }
}
