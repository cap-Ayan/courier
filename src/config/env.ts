import { plainToInstance, Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsNumber, IsString, Max, Min, validateSync } from 'class-validator';

/** Every setting Courier reads. Defaults match docker-compose.yml when run on the host. */
export class Env {
  @IsString() @IsNotEmpty() RABBITMQ_URL = 'amqp://courier:courier@localhost:5674';
  @IsString() @IsNotEmpty() REDIS_URL = 'redis://localhost:6381';
  @IsString() @IsNotEmpty() SMTP_URL = 'smtp://localhost:1025';
  @IsString() @IsNotEmpty() EMAIL_FROM = 'Courier <courier@example.com>';

  @Type(() => Number) @IsInt() @Min(1) @Max(65535) API_PORT: number = 4100;
  @Type(() => Number) @IsInt() @Min(1) RATE_LIMIT_PER_MINUTE: number = 60;
  /** Share of SMS / push sends that fail on purpose, to show retries. 0 turns it off. */
  @Type(() => Number) @IsNumber() @Min(0) @Max(1) SIMULATED_FAILURE_RATE: number = 0.2;
}

export function validateEnv(raw: Record<string, unknown>): Env {
  const env = plainToInstance(Env, raw, { exposeDefaultValues: true });
  const problems = validateSync(env).map((e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`);
  if (problems.length) throw new Error(`Invalid environment configuration:\n - ${problems.join('\n - ')}`);
  return env;
}
