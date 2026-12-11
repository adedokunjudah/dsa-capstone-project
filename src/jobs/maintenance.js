import { offerNextWaitlisted } from '../services/waitlistService.js';

export async function runMaintenance({ repository, now = () => new Date() }) {
  const at = now();
  const asOf = at.toISOString();
  return repository.transaction((tx) => {
    const expiredBookings = tx.listExpiredPendingBookings(asOf);
    let bookingsExpired = 0;
    for (const booking of expiredBookings) {
      if (!tx.updateBookingIfStatus(booking.reference, 'pending', { ...booking, status: 'cancelled', cancelledAt: asOf })) continue;
      if (!tx.releaseSeats(booking.tierId, booking.quantity)) throw new Error(`Could not release seats for expired booking ${booking.reference}`);
      bookingsExpired += 1;
      offerNextWaitlisted(tx, booking.tierId, at);
    }
    const expiredOffers = tx.listExpiredWaitlistOffers(asOf);
    let offersExpired = 0;
    for (const offer of expiredOffers) {
      if (!tx.updateWaitlistOffer(offer.id, 'offered', { ...offer, status: 'expired' })) continue;
      if (!tx.releaseSeats(offer.tierId, offer.quantity)) throw new Error(`Could not release seats for expired offer ${offer.id}`);
      offersExpired += 1;
      offerNextWaitlisted(tx, offer.tierId, at);
    }
    return { bookingsExpired, offersExpired };
  });
}
