import { DomainError } from '../domain/errors.js';
import { newId } from '../domain/ids.js';
import { requireQuantity, requireText } from '../domain/validation.js';
import { requireActor } from './eventService.js';

export const WAITLIST_OFFER_MS = 15 * 60 * 1000;

export function offerNextWaitlisted(tx, tierId, now) {
  const tier = tx.findTier(tierId);
  if (!tier) return undefined;
  for (const entry of tx.listQueuedWaitlistEntries(tierId)) {
    if (!tx.reserveSeats(tierId, entry.quantity)) continue;
    if (!tx.updateWaitlistEntry(entry.id, 'queued', { ...entry, status: 'offered' })) {
      tx.releaseSeats(tierId, entry.quantity);
      continue;
    }
    const offer = {
      id: newId(),
      entryId: entry.id,
      tierId,
      userId: entry.userId,
      quantity: entry.quantity,
      status: 'offered',
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + WAITLIST_OFFER_MS).toISOString(),
    };
    tx.insertWaitlistOffer(offer);
    return offer;
  }
  return undefined;
}

export function createWaitlistService({ repository, now = () => new Date() }) {
  return {
    async join(userId, input) {
      const actorId = requireActor(userId);
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new DomainError('VALIDATION', 'Request body must be a JSON object');
      }
      const tierId = requireText(input.tierId, 'tierId');
      const quantity = input.quantity === undefined ? 1 : input.quantity;
      requireQuantity(quantity);
      const createdAt = now().toISOString();
      return repository.transaction((tx) => {
        const tier = tx.findTier(tierId);
        if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
        if (tier.sold < tier.capacity) throw new DomainError('NOT_SOLD_OUT', 'This ticket tier still has seats available');
        if (tx.findActiveWaitlistEntry(tierId, actorId)) {
          throw new DomainError('ALREADY_ON_WAITLIST', 'You are already on this waitlist');
        }
        const entry = { id: newId(), tierId, userId: actorId, quantity, createdAt, status: 'queued' };
        tx.insertWaitlistEntry(entry);
        return entry;
      });
    },
    async accept(userId, offerId, makeBooking) {
      const actorId = requireActor(userId);
      const at = now();
      return repository.transaction((tx) => {
        const offer = tx.findWaitlistOffer(offerId);
        if (!offer || offer.userId !== actorId) throw new DomainError('NOT_FOUND', 'Waitlist offer not found');
        if (offer.status !== 'offered' || offer.expiresAt <= at.toISOString()) {
          throw new DomainError('OFFER_EXPIRED', 'This waitlist offer has expired');
        }
        const tier = tx.findTier(offer.tierId);
        const event = tier && tx.findEvent(tier.eventId);
        if (!tier || !event || event.status !== 'published') {
          throw new DomainError('INVALID_STATE', 'This event is no longer open for booking');
        }
        const booking = makeBooking({ tx, offer, tier, event, at });
        if (!tx.insertBooking(booking)) throw new DomainError('INVALID_STATE', 'Could not create booking from this offer');
        if (!tx.updateWaitlistOffer(offer.id, 'offered', { ...offer, status: 'accepted', bookingReference: booking.reference })) {
          throw new DomainError('OFFER_EXPIRED', 'This waitlist offer has expired');
        }
        return booking;
      });
    },
    async listMine(userId) {
      return repository.listActiveOffersForUser(requireActor(userId));
    },
  };
}
