import { Logger } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { PermanentError, type ChannelProvider, type Job } from '../notifications/job';

/** Real email over SMTP. Locally that's Mailpit (http://localhost:8025), which catches everything. */
export class SmtpEmailProvider implements ChannelProvider {
  private readonly transport: Transporter;

  constructor(smtpUrl: string, private readonly from: string) {
    this.transport = createTransport(smtpUrl);
  }

  async send(job: Job) {
    try {
      await this.transport.sendMail({ from: this.from, to: job.to, subject: job.subject ?? 'Notification', text: job.message });
    } catch (err) {
      const code = (err as { responseCode?: number }).responseCode;
      // SMTP 5xx means the server refused this message for good (bad address, policy); 4xx and network errors may pass later.
      if (code && code >= 500) throw new PermanentError((err as Error).message);
      throw err;
    }
  }
}

/**
 * Stand-in for an SMS gateway or push service: logs the message and fails a share of sends on purpose,
 * so retries and the dead-letter queue can be seen working.
 * shortcut: simulated; swap in a Twilio (SMS) or FCM (push) client implementing ChannelProvider.
 */
export class SimulatedProvider implements ChannelProvider {
  private readonly logger: Logger;

  constructor(name: string, private readonly failureRate: number, private readonly random = Math.random) {
    this.logger = new Logger(name);
  }

  async send(job: Job) {
    await new Promise((r) => setTimeout(r, 50));
    if (this.random() < this.failureRate) throw new Error('gateway timeout (simulated)');
    this.logger.log(`→ ${job.to}: ${job.message}`);
  }
}
