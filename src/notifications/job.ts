/** The channels Courier delivers to, and what travels through the queues for each one. */
export const CHANNELS = ['email', 'sms', 'push'] as const;
export type Channel = (typeof CHANNELS)[number];

/** One delivery: a notification on one channel. `attempt` starts at 1. */
export interface Job {
  id: string;
  channel: Channel;
  to: string;
  subject?: string;
  message: string;
  attempt: number;
}

/** Wait before attempt 2, 3 and 4. After the last one fails, the job goes to the dead-letter queue. */
export const RETRY_DELAYS_MS = [2_000, 10_000, 60_000];

export const retryDelay = (failedAttempt: number): number | null => RETRY_DELAYS_MS[failedAttempt - 1] ?? null;

/** A failure that retrying can't fix (bad address, rejected by the provider). */
export class PermanentError extends Error {}

export interface ChannelProvider {
  send(job: Job): Promise<void>;
}

export const PROVIDERS = Symbol('PROVIDERS');
