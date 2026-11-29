import { redact } from '../src/backup/pg-tools.js';

export function evalFailure(error: unknown, key: string | undefined): string {
  const errors = error instanceof AggregateError ? [error, ...error.errors] : [error];
  const message = errors
    .map((cause) => (cause instanceof Error ? cause.message : String(cause)))
    .filter(Boolean)
    .join('; ');
  const safe = redact(message || 'Evaluation failed to start.');
  return key ? safe.split(key).join('[KEY]') : safe;
}
