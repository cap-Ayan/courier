import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from './config/env';
import { CoreModule } from './core/core.module';
import { PROVIDERS, type Channel, type ChannelProvider } from './notifications/job';
import { SimulatedProvider, SmtpEmailProvider } from './worker/providers';
import { WorkerService } from './worker/worker.service';

@Module({
  imports: [CoreModule],
  providers: [
    {
      provide: PROVIDERS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): Record<Channel, ChannelProvider> => {
        const failureRate = config.get('SIMULATED_FAILURE_RATE', { infer: true });
        return {
          email: new SmtpEmailProvider(config.get('SMTP_URL', { infer: true }), config.get('EMAIL_FROM', { infer: true })),
          sms: new SimulatedProvider('SMS', failureRate),
          push: new SimulatedProvider('Push', failureRate),
        };
      },
    },
    WorkerService,
  ],
})
export class WorkerModule {}
