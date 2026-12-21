# Courier

A notification microservice. Send one API call and Courier delivers it by email, SMS and push through RabbitMQ, with retries and backoff, a dead-letter queue, rate limiting, idempotency keys, and a delivery log for every notification.

**Stack:** NestJS · TypeScript · RabbitMQ · Redis · Docker · Nodemailer (SMTP)

## How it works

```
POST /notifications ─► API: validate, rate-limit (Redis), idempotency check (Redis),
                        write delivery log (Redis), publish one job per channel, wait for broker confirm ─► 202
                                   │
              exchange "courier" ──┼── email ─► courier.email ─┐
                                   ├── sms   ─► courier.sms   ─┼─► worker(s) ─► provider
                                   └── push  ─► courier.push  ─┘        │
                                                                        ├─ ok ─► log "delivered"
                     courier.<channel>.retry.{2s,10s,60s} ◄─ temporary ─┤
                     (TTL, then dead-lettered back to the exchange)     │
                                                     courier.dead ◄─────┘  out of retries / permanent
```

- **API and worker are separate processes** from one codebase (`dist/main.js`, `dist/worker.js`); run as many workers as you need.
- **No lost messages:** the API answers 202 only after RabbitMQ confirms the jobs are stored; messages are persistent and queues durable. If the broker is down, the API answers 503 and the client can retry with the same idempotency key.
- **Retries with backoff:** a failed job waits in a per-channel retry queue (2s, then 10s, then 60s) using RabbitMQ message TTL and dead-lettering, so there are no timers in the worker. After 4 attempts, or at once on a permanent error such as an SMTP 5xx, the job goes to `courier.dead` for inspection.
- **At-least-once, without double sends:** jobs are acked only after the outcome is recorded; a redelivered job that was already delivered is skipped.
- **Rate limiting:** a per-client, one-minute window counted in Redis, so the limit holds across API instances. Responses carry `X-RateLimit-*`, and `Retry-After` on 429.
- **Idempotency:** the same `Idempotency-Key` header within 24 hours returns the original notification instead of sending again.
- **Delivery logs:** status per channel plus a timestamped event log, kept 7 days in Redis.
- **Reconnects:** both processes reconnect to RabbitMQ with backoff and rebuild their channels, topology and consumers.

Email is real SMTP (Mailpit catches it locally). SMS and push are **simulated**: they log the message and fail a share of sends on purpose (`SIMULATED_FAILURE_RATE`) so retries are visible. A real gateway (Twilio, FCM) is one class implementing `ChannelProvider` in `src/worker/providers.ts`.

## Run it

Requirements: Node.js 22+, Docker.

```bash
cd courier
cp .env.example .env
docker compose up -d rabbitmq redis mailpit
npm install
npm run start:api        # http://localhost:4100
npm run start:worker     # second terminal
```

Or run everything in containers, with 2 workers: `docker compose --profile app up -d --build`

- Emails: http://localhost:8025 (Mailpit)
- Queues: http://localhost:15674 (RabbitMQ, `courier` / `courier`)

Tests: `npm test` · Type check: `npm run typecheck`

## API

```bash
curl -X POST localhost:4100/notifications \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: order-123-shipped' \
  -d '{"to":{"email":"ayan@example.com","phone":"+919876543210","deviceToken":"device-abc"},
       "subject":"Your order shipped","message":"Order #123 is on its way."}'
# 202 {"id":"…","channels":["email","sms","push"],"statusUrl":"/notifications/…"}
```

| Method | Path | Description |
|---|---|---|
| `POST` | `/notifications` | `{ to: { email?, phone? (E.164), deviceToken? }, channels?, subject?, message }`. `channels` defaults to every channel with a recipient. Optional `Idempotency-Key` header. |
| `GET` | `/notifications/:id` | Status and attempts per channel, plus the event log |
| `GET` | `/health` | Redis and RabbitMQ connection status |

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `RABBITMQ_URL` | `amqp://courier:courier@localhost:5674` | Broker |
| `REDIS_URL` | `redis://localhost:6381` | Rate limits, idempotency keys, delivery logs |
| `SMTP_URL` | `smtp://localhost:1025` | Email server (Mailpit locally) |
| `EMAIL_FROM` | `Courier <courier@example.com>` | Sender address |
| `API_PORT` | `4100` | API port |
| `RATE_LIMIT_PER_MINUTE` | `60` | Requests per client per minute |
| `SIMULATED_FAILURE_RATE` | `0.2` | Share of SMS/push sends that fail on purpose (0 = off) |
