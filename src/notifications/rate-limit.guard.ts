import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import type { Redis } from 'ioredis';
import type { Env } from '../config/env';
import { REDIS } from '../core/delivery-log';

/**
 * Fixed one-minute window per client IP, counted in Redis so every API instance shares the limit.
 * shortcut: keyed by IP; key by API key once clients authenticate, and set Express "trust proxy" behind a load balancer.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly limit: number;

  constructor(@Inject(REDIS) private readonly redis: Redis, config: ConfigService<Env, true>) {
    this.limit = config.get('RATE_LIMIT_PER_MINUTE', { infer: true });
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const now = Date.now();
    const key = `courier:rl:${req.ip}:${Math.floor(now / 60_000)}`;
    const [[, count]] = (await this.redis.multi().incr(key).expire(key, 60).exec()) as [[null, number]];

    res.setHeader('X-RateLimit-Limit', this.limit);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, this.limit - count));
    if (count > this.limit) {
      res.setHeader('Retry-After', 60 - Math.floor((now % 60_000) / 1000));
      throw new HttpException(`Rate limit is ${this.limit} requests per minute.`, HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}
