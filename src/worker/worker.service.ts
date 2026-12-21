import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { DeliveryLog } from '../core/delivery-log';
import { DEAD_QUEUE, queueFor, RabbitService, retryQueueFor } from '../core/rabbit.service';
import { CHANNELS, PermanentError, PROVIDERS, retryDelay, type Channel, type ChannelProvider, type Job } from '../notifications/job';

@Injectable()
export class WorkerService implements OnApplicationBootstrap {
  private readonly logger = new Logger(WorkerService.name);

  constructor(
    private readonly rabbit: RabbitService,
    private readonly log: DeliveryLog,
    @Inject(PROVIDERS) private readonly providers: Record<Channel, ChannelProvider>,
  ) {}

  async onApplicationBootstrap() {
    for (const c of CHANNELS) await this.rabbit.consume(queueFor(c), (body) => this.handle(body as Job));
    this.logger.log(`Consuming ${CHANNELS.map(queueFor).join(', ')}`);
  }

  /**
   * Delivers one job. Provider failures are handled here (retry or dead-letter) and never thrown;
   * a throw means Redis or RabbitMQ failed, and the message goes back on the queue.
   */
  async handle(job: Job) {
    // At-least-once delivery: after a crash between sending and acking, the job comes back. Don't send twice.
    if (await this.log.isDelivered(job.id, job.channel)) return;
    try {
      await this.providers[job.channel].send(job);
    } catch (err) {
      return this.failed(job, err as Error);
    }
    await this.log.record(job.id, job.channel, job.attempt, 'delivered');
  }

  private async failed(job: Job, error: Error) {
    const delay = error instanceof PermanentError ? null : retryDelay(job.attempt);
    if (delay === null) {
      await this.rabbit.publish('', DEAD_QUEUE, { ...job, error: error.message });
      await this.log.record(job.id, job.channel, job.attempt, 'failed', error.message);
      this.logger.warn(`${job.channel} ${job.id} failed for good after attempt ${job.attempt}: ${error.message}`);
      return;
    }
    await this.rabbit.publish('', retryQueueFor(job.channel, delay), { ...job, attempt: job.attempt + 1 });
    await this.log.record(job.id, job.channel, job.attempt, 'retrying', `${error.message}; retry in ${delay / 1000}s`);
  }
}
