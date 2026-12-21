import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { connect, type ChannelModel, type ConfirmChannel, type RecoveringChannelModel } from 'amqplib';
import type { Env } from '../config/env';
import { CHANNELS, RETRY_DELAYS_MS, type Channel } from '../notifications/job';

export const EXCHANGE = 'courier';
export const DEAD_QUEUE = 'courier.dead';
export const queueFor = (c: Channel) => `courier.${c}`;
export const retryQueueFor = (c: Channel, delayMs: number) => `courier.${c}.retry.${delayMs / 1000}s`;

type Handler = (body: unknown) => Promise<void>;

/**
 * Topology:
 *   exchange "courier" (direct) ─ email ─► courier.email ─┐
 *                               ─ sms   ─► courier.sms   ─┼─► worker
 *                               ─ push  ─► courier.push  ─┘
 *   A failed job waits in courier.<channel>.retry.<n>s (message TTL), then RabbitMQ dead-letters it
 *   back to the exchange with its channel as routing key. Jobs out of retries go to courier.dead.
 */
@Injectable()
export class RabbitService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitService.name);
  private connection: RecoveringChannelModel;
  private model?: ChannelModel;
  private publisher?: ConfirmChannel;
  private readonly consumers = new Map<string, Handler>();

  constructor(private readonly config: ConfigService<Env, true>) {}

  async onModuleInit() {
    this.connection = await connect(this.config.get('RABBITMQ_URL', { infer: true }), {
      recovery: { initialMaxRetries: 10, maxRetries: Infinity, maxDelay: 10_000, setup: (model: ChannelModel) => this.setup(model) },
    });
    // Required with recovery: without an error listener the process exits instead of reconnecting.
    this.connection.on('error', (err) => this.logger.warn(`RabbitMQ error: ${err.message}`));
    this.connection.on('disconnect', () => {
      this.publisher = undefined;
      this.logger.warn('RabbitMQ disconnected; reconnecting');
    });
  }

  async onModuleDestroy() {
    await this.connection?.close().catch(() => undefined);
  }

  /** Runs after every (re)connect: channels, topology and consumers don't survive a reconnect. */
  private async setup(model: ChannelModel) {
    const ch = await model.createConfirmChannel();
    await ch.assertExchange(EXCHANGE, 'direct', { durable: true });
    for (const c of CHANNELS) {
      await ch.assertQueue(queueFor(c), { durable: true });
      await ch.bindQueue(queueFor(c), EXCHANGE, c);
      for (const delay of RETRY_DELAYS_MS) {
        await ch.assertQueue(retryQueueFor(c, delay), {
          durable: true,
          arguments: { 'x-message-ttl': delay, 'x-dead-letter-exchange': EXCHANGE, 'x-dead-letter-routing-key': c },
        });
      }
    }
    await ch.assertQueue(DEAD_QUEUE, { durable: true });
    this.model = model;
    this.publisher = ch;
    for (const [queue, handler] of this.consumers) await this.startConsumer(model, queue, handler);
    this.logger.log('RabbitMQ connected, topology ready');
  }

  /** Publishes a persistent message and resolves once the broker has confirmed it is stored. */
  async publish(exchange: string, routingKey: string, body: unknown): Promise<void> {
    if (!this.publisher) throw new Error('RabbitMQ is not connected');
    this.publisher.publish(exchange, routingKey, Buffer.from(JSON.stringify(body)), {
      persistent: true,
      contentType: 'application/json',
    });
    await this.publisher.waitForConfirms();
  }

  /** Delivers each message to the handler; acks on success, requeues after a pause if it throws. */
  async consume(queue: string, handler: Handler) {
    this.consumers.set(queue, handler);
    if (this.model) await this.startConsumer(this.model, queue, handler);
  }

  private async startConsumer(model: ChannelModel, queue: string, handler: Handler) {
    const ch = await model.createChannel();
    await ch.prefetch(10);
    await ch.consume(queue, async (msg) => {
      if (!msg) return; // consumer cancelled by the broker; setup() restarts it on reconnect
      let body: unknown;
      try {
        body = JSON.parse(msg.content.toString());
      } catch {
        this.logger.error(`Unparseable message on ${queue}; moving it to ${DEAD_QUEUE}`);
        ch.sendToQueue(DEAD_QUEUE, msg.content, { persistent: true });
        return ch.ack(msg);
      }
      try {
        await handler(body);
        ch.ack(msg);
      } catch (err) {
        // Infrastructure failure (Redis or RabbitMQ down): hand the message back after a pause.
        this.logger.error(`Handler failed on ${queue}: ${(err as Error).message}`);
        setTimeout(() => {
          try {
            ch.nack(msg, false, true);
          } catch {
            // Channel already closed: the broker redelivers unacked messages on its own.
          }
        }, 2_000);
      }
    });
  }

  get connected() {
    return Boolean(this.publisher);
  }
}
