import cors from 'cors';
import express, { type ErrorRequestHandler, type Express } from 'express';
import mongoose from 'mongoose';
import type { HealthResponse } from '@circutrace/shared-types';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { env } from './config/env.js';

// Assemble the API middleware stack and lightweight health/readiness endpoints.
export const app: Express = express();

app.disable('x-powered-by');
app.use(helmet());
app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use((request, response, next) => {
  const startedAt = Date.now();
  response.on('finish', () => {
    console.info(JSON.stringify({
      level: 'info',
      event: 'http_request',
      method: request.method,
      path: request.path,
      statusCode: response.statusCode,
      durationMs: Date.now() - startedAt,
    }));
  });
  next();
});
app.use(
  '/api',
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
  }),
);

app.get('/api/v1/health', (_request, response) => {
  const health: HealthResponse = {
    status: 'ok',
    service: 'circutrace-api',
    timestamp: new Date().toISOString(),
  };
  response.status(200).json({ data: health });
});

app.get('/api/v1/ready', (_request, response) => {
  const databaseConnected = mongoose.connection.readyState === 1;
  response.status(databaseConnected ? 200 : 503).json({
    data: { status: databaseConnected ? 'ready' : 'not_ready' },
  });
});

app.use((_request, response) => {
  response.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: 'The requested resource was not found.',
    },
  });
});

// Normalize parser and unexpected failures into a stable, non-sensitive API shape.
const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  void next;
  const candidate = error as { status?: number; type?: string };
  const status = candidate.status === 413 ? 413 : candidate.status === 400 ? 400 : 500;
  const code =
    candidate.type === 'entity.too.large'
      ? 'PAYLOAD_TOO_LARGE'
      : candidate.type === 'entity.parse.failed'
        ? 'INVALID_JSON'
        : 'INTERNAL_ERROR';
  const message =
    status === 413
      ? 'The request body exceeds the allowed size.'
      : status === 400
        ? 'The request body contains invalid JSON.'
        : 'An unexpected server error occurred.';

  if (status === 500) {
    console.error('Unhandled API request error', error);
  }

  response.status(status).json({ error: { code, message } });
};

app.use(errorHandler);
