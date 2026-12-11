const copy = (record) => (record === undefined ? undefined : structuredClone(record));
export function createMemoryRepository() {
  const events = new Map(); const tiers = new Map(); const bookings = new Map(); const users = new Map(); const waitlist = new Map();
  return {
    async insertUser(user) { users.set(user.id, copy(user)); return copy(user); },
    async findUserByEmail(email) { return copy([...users.values()].find((u) => u.email === email)); },
    async findUserById(id) { return copy(users.get(id)); },
    async insertEvent(event) { events.set(event.id, copy(event)); return copy(event); },
    async findEvent(id) { return copy(events.get(id)); },
    async updateEvent(event) { events.set(event.id, copy(event)); return copy(event); },
    async listEvents() { return [...events.values()].map(copy); },
    async insertTier(tier) { tiers.set(tier.id, copy(tier)); return copy(tier); },
    async findTier(id) { return copy(tiers.get(id)); },
    async updateTier(tier) { tiers.set(tier.id, copy(tier)); return copy(tier); },
    async listTiersForEvent(eventId) { return [...tiers.values()].filter((t) => t.eventId === eventId).map(copy); },
    async reserveSeats(tierId, quantity) { const tier = tiers.get(tierId); if (!tier || tier.sold + quantity > tier.capacity) return false; tier.sold += quantity; return true; },
    async releaseSeats(tierId, quantity) { const tier = tiers.get(tierId); if (!tier || tier.sold < quantity) return false; tier.sold -= quantity; return true; },
    async insertBooking(booking) { bookings.set(booking.reference, copy(booking)); return copy(booking); },
    async findBookingByReference(reference) { return copy(bookings.get(reference)); },
    async listBookingsForUser(userId) { return [...bookings.values()].filter((b) => b.userId === userId).map(copy); },
    async updateBooking(booking) { bookings.set(booking.reference, copy(booking)); return copy(booking); },
    async insertWaitlistEntry(entry) { waitlist.set(entry.id, copy(entry)); return copy(entry); },
    async findWaitlistEntry(id) { return copy(waitlist.get(id)); },
    async findWaitlistEntryForUser(tierId,userId) { return copy([...waitlist.values()].find(e=>e.tierId===tierId&&e.userId===userId)); },
    async listWaitlistForTier(tierId,status) { return [...waitlist.values()].filter(e=>e.tierId===tierId&&(!status||e.status===status)).sort((a,b)=>a.joinedAt.localeCompare(b.joinedAt)).map(copy); },
    async listWaitlistForUser(userId) { return [...waitlist.values()].filter(e=>e.userId===userId).sort((a,b)=>a.joinedAt.localeCompare(b.joinedAt)).map(copy); },
    async updateWaitlistEntry(entry) { waitlist.set(entry.id, copy(entry)); return copy(entry); },
    async cancelBookingAtomic(reference,cancelledAt) {
      const booking=bookings.get(reference); if(!booking||booking.status==='cancelled'||booking.status==='refunded') return null;
      const tier=tiers.get(booking.tierId); if(!tier||tier.sold<booking.quantity) return null;
      const updated={...copy(booking),status:booking.status==='paid'?'refunded':'cancelled',cancelledAt};
      tier.sold-=booking.quantity; bookings.set(reference,updated); return copy(updated);
    },
    async expirePendingAtomic(now) {
      const changed=[];
      for(const [reference,booking] of bookings) if(booking.status==='pending'&&booking.holdUntil&&booking.holdUntil<=now) {
        const tier=tiers.get(booking.tierId); if(tier) tier.sold-=booking.quantity;
        const updated={...booking,status:'cancelled',cancelledAt:now}; bookings.set(reference,updated); changed.push(copy(updated));
      }
      return changed;
    },
    async acceptWaitlistOfferAtomic(offerId,userId,now,holdUntil,booking) {
      const offer=waitlist.get(offerId);
      if(!offer||offer.userId!==userId||offer.status!=='offered'||!offer.offerExpiresAt||offer.offerExpiresAt<=now) return null;
      const tier=tiers.get(offer.tierId); if(!tier||tier.sold+offer.quantity>tier.capacity) return null;
      tier.sold+=offer.quantity;
      const saved={...copy(booking),status:'pending',holdUntil}; bookings.set(saved.reference,saved);
      waitlist.set(offerId,{...offer,status:'accepted',bookingReference:saved.reference});
      return copy(saved);
    },
    close() {},
  };
}
