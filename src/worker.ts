import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

/** Queue consumer: delivers jobs, retries with backoff, dead-letters what can't be delivered. Scale by running more. */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  Logger.log('Courier worker started', 'Bootstrap');
}
void bootstrap();
