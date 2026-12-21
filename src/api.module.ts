import { Module } from '@nestjs/common';
import { CoreModule } from './core/core.module';
import { NotificationsController } from './notifications/notifications.controller';
import { NotificationsService } from './notifications/notifications.service';
import { RateLimitGuard } from './notifications/rate-limit.guard';

@Module({
  imports: [CoreModule],
  controllers: [NotificationsController],
  providers: [NotificationsService, RateLimitGuard],
})
export class ApiModule {}
