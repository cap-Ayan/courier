import { BadRequestException } from '@nestjs/common';
import type { DeliveryLog } from '../core/delivery-log';
import type { RabbitService } from '../core/rabbit.service';
import { PermanentError, retryDelay, type ChannelProvider, type Job } from '../notifications/job';
import { resolveChannels } from '../notifications/notifications.service';
import { SendNotificationDto } from '../notifications/send-notification.dto';
import { WorkerService } from './worker.service';

const job = (attempt = 1): Job => ({ id: 'n1', channel: 'sms', to: '+919876543210', message: 'hi', attempt });

function setup(send: ChannelProvider['send'], delivered = false) {
  const published: [string, string, unknown][] = [];
  const records: unknown[][] = [];
  const rabbit = { publish: async (...a: [string, string, unknown]) => void published.push(a) } as unknown as RabbitService;
  const log = {
    isDelivered: async () => delivered,
    record: async (...a: unknown[]) => void records.push(a),
  } as unknown as DeliveryLog;
  const provider = { send };
  const worker = new WorkerService(rabbit, log, { email: provider, sms: provider, push: provider });
  return { worker, published, records };
}

describe('WorkerService.handle', () => {
  it('records a delivery', async () => {
    const { worker, published, records } = setup(async () => {});
    await worker.handle(job());
    expect(published).toEqual([]);
    expect(records).toEqual([['n1', 'sms', 1, 'delivered']]);
  });

  it('schedules a retry with backoff on a temporary failure', async () => {
    const { worker, published, records } = setup(async () => { throw new Error('timeout'); });
    await worker.handle(job(2));
    expect(published).toEqual([['', 'courier.sms.retry.10s', { ...job(2), attempt: 3 }]]);
    expect(records).toEqual([['n1', 'sms', 2, 'retrying', 'timeout; retry in 10s']]);
  });

  it('dead-letters after the last attempt, or at once on a permanent failure', async () => {
    const last = setup(async () => { throw new Error('timeout'); });
    await last.worker.handle(job(4));
    expect(last.published).toEqual([['', 'courier.dead', { ...job(4), error: 'timeout' }]]);
    expect(last.records[0]).toEqual(['n1', 'sms', 4, 'failed', 'timeout']);

    const permanent = setup(async () => { throw new PermanentError('550 no such user'); });
    await permanent.worker.handle(job(1));
    expect(permanent.published[0][1]).toBe('courier.dead');
  });

  it('skips a redelivered job that was already delivered', async () => {
    let sends = 0;
    const { worker, records } = setup(async () => void sends++, true);
    await worker.handle(job());
    expect(sends).toBe(0);
    expect(records).toEqual([]);
  });

  it('lets infrastructure errors through so the message is requeued', async () => {
    const { worker } = setup(async () => {});
    (worker as unknown as { log: DeliveryLog }).log.record = async () => { throw new Error('redis down'); };
    await expect(worker.handle(job())).rejects.toThrow('redis down');
  });
});

describe('retryDelay', () => {
  it('backs off 2s, 10s, 60s, then stops', () => {
    expect([1, 2, 3, 4].map(retryDelay)).toEqual([2000, 10000, 60000, null]);
  });
});

describe('resolveChannels', () => {
  const dto = (d: Partial<SendNotificationDto>) => Object.assign(new SendNotificationDto(), { message: 'hi', ...d });

  it('defaults to every channel with a recipient', () => {
    expect(resolveChannels(dto({ to: { email: 'a@b.co', phone: '+919876543210' } }))).toEqual(['email', 'sms']);
  });

  it('rejects channels without a recipient, and no recipients at all', () => {
    expect(() => resolveChannels(dto({ to: { email: 'a@b.co' }, channels: ['email', 'push'] }))).toThrow(
      'channel "push" needs to.deviceToken',
    );
    expect(() => resolveChannels(dto({ to: {} }))).toThrow(BadRequestException);
  });
});
