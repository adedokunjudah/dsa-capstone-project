import { DomainError } from './errors.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export function calculateRefund({ amountCents, startsAt, now }) {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
    throw new DomainError('VALIDATION', 'amountCents must be a non-negative whole number');
  }
  const startsAtMs = new Date(startsAt).getTime();
  const nowMs = new Date(now).getTime();
  if (!Number.isFinite(startsAtMs) || !Number.isFinite(nowMs)) {
    throw new DomainError('VALIDATION', 'Event start and current time must be valid dates');
  }
  if (startsAtMs <= nowMs) throw new DomainError('EVENT_STARTED', 'This event has already started');

  const remainingMs = startsAtMs - nowMs;
  const percentage = remainingMs >= 7 * DAY_MS ? 100 : remainingMs >= 2 * DAY_MS ? 50 : 0;
  return { amountCents: Math.floor((amountCents * percentage) / 100), percentage };
}
