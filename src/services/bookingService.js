import { assertTransition } from '../domain/bookingStateMachine.js';
import { DomainError } from '../domain/errors.js';
import { newId, referenceCode } from '../domain/ids.js';
import { requireQuantity, requireText, soldOutError } from '../domain/validation.js';
import { requireActor } from './eventService.js';

export const REFUND_POLICY = Object.freeze({
  description: 'Full refund when cancelled at least 24 hours before the event; 50% when cancelled less than 24 hours before the event; no refund after the event starts.',
  fullRefundHours: 24,
});

export function calculateRefund(amountCents, eventStartsAt, cancelledAt) {
  const starts = Date.parse(eventStartsAt); const cancelled = Date.parse(cancelledAt);
  if (!Number.isFinite(starts) || !Number.isFinite(cancelled) || cancelled >= starts) return { refundCents:0, label:'0% refund (event has started)' };
  const hoursBefore = (starts - cancelled) / 3600000;
  if (hoursBefore >= REFUND_POLICY.fullRefundHours) return { refundCents:amountCents, label:'100% refund (24+ hours before start)' };
  return { refundCents:Math.floor(amountCents / 2), label:'50% refund (less than 24 hours before start)' };
}

function publicBooking(b) {
  if (!b) return b;
  const {id,userId,chargeId,...visible}=b;
  return visible;
}

export function createBookingService({ repository, paymentGateway, now=()=>new Date(), holdMinutes=10, offerMinutes=15 }) {
  async function own(actorId, reference) {
    const b=await repository.findBookingByReference(String(reference).toUpperCase());
    if(!b||b.userId!==actorId) throw new DomainError('NOT_FOUND','Booking not found');
    return b;
  }
  async function uniqueReference() { let r; do r=referenceCode(); while(await repository.findBookingByReference(r)); return r; }

  async function offerNextForTier(tier, current) {
    const waiting=await repository.listWaitlistForTier(tier.id,'waiting');
    if(!waiting.length||tier.sold>=tier.capacity) return;
    const oldest=waiting[0];
    await repository.updateWaitlistEntry({...oldest,status:'offered',offeredAt:current,offerExpiresAt:new Date(Date.parse(current)+offerMinutes*60000).toISOString()});
  }

  async function processExpiries() {
    const current=now().toISOString();
    if(typeof repository.expirePendingAtomic==='function') await repository.expirePendingAtomic(current);
    for(const event of await repository.listEvents()) for(const tier of await repository.listTiersForEvent(event.id)) {
      const offered=await repository.listWaitlistForTier(tier.id,'offered');
      for(const entry of offered) if(entry.offerExpiresAt&&entry.offerExpiresAt<=current) {
        await repository.updateWaitlistEntry({...entry,status:'expired',bookingReference:null});
      }
      const fresh=await repository.findTier(tier.id); await offerNextForTier(fresh||tier,current);
    }
  }

  return {
    async book(actorId,input) {
      await processExpiries();
      const userId=requireActor(actorId);
      if(!input||typeof input!=='object'||Array.isArray(input)) throw new DomainError('VALIDATION','Request body must be a JSON object');
      const tierId=requireText(input.tierId,'tierId'); const quantity=requireQuantity(input.quantity);
      const tier=await repository.findTier(tierId); if(!tier) throw new DomainError('NOT_FOUND','Ticket tier not found');
      const event=await repository.findEvent(tier.eventId); if(!event||event.status!=='published') throw new DomainError('INVALID_STATE','This event is not open for booking');
      if(!(await repository.reserveSeats(tierId,quantity))) throw soldOutError(await repository.findTier(tierId)||tier);
      const current=now(); const booking={id:newId(),reference:await uniqueReference(),userId,eventId:event.id,tierId,quantity,amountCents:tier.priceCents*quantity,status:'pending',createdAt:current.toISOString(),holdUntil:new Date(current.getTime()+holdMinutes*60000).toISOString()};
      try{return publicBooking(await repository.insertBooking(booking));}catch(error){await repository.releaseSeats(tierId,quantity);throw error;}
    },
    async getBooking(actorId,reference) {
      await processExpiries();
      return publicBooking(await own(requireActor(actorId),String(reference).toUpperCase()));
    },
    async listMine(actorId) {
      await processExpiries();
      return (await repository.listBookingsForUser(requireActor(actorId))).map(publicBooking);
    },
    async pay(actorId,reference,input) {
      await processExpiries();
      const booking=await own(requireActor(actorId),String(reference).toUpperCase()); assertTransition(booking.status,'paid');
      const paymentToken=requireText(input?.paymentToken,'paymentToken');
      const charge=await paymentGateway.charge({amountCents:booking.amountCents,paymentToken,idempotencyKey:booking.reference});
      if(charge.status!=='succeeded') throw new DomainError('PAYMENT_DECLINED','The card was declined. Try another card.');
      return publicBooking(await repository.updateBooking({...booking,status:'paid',chargeId:charge.chargeId,paidAt:now().toISOString()}));
    },
    async cancel(actorId,reference) {
      await processExpiries();
      const userId=requireActor(actorId); const booking=await own(userId,String(reference).toUpperCase());
      assertTransition(booking.status,booking.status==='paid'?'refunded':'cancelled');
      const cancelledAt=now().toISOString();
      const cancelled=await repository.cancelBookingAtomic(booking.reference,cancelledAt);
      if(!cancelled) throw new DomainError('INVALID_TRANSITION','This booking is already cancelled or released');
      let update=cancelled;
      if(cancelled.status==='refunded') {
        const event=await repository.findEvent(cancelled.eventId);
        const refund=calculateRefund(cancelled.amountCents,event.startsAt,cancelledAt);
        update=await repository.updateBooking({...cancelled,refundCents:refund.refundCents,refundPolicy:REFUND_POLICY.description,refundedAt:cancelledAt});
      }
      await processExpiries();
      return publicBooking(update);
    },
    async joinWaitlist(actorId,input) {
      await processExpiries();
      const userId=requireActor(actorId);
      if(!input||typeof input!=='object'||Array.isArray(input)) throw new DomainError('VALIDATION','Request body must be a JSON object');
      const tierId=requireText(input.tierId,'tierId'); const quantity=requireQuantity(input.quantity);
      const tier=await repository.findTier(tierId); if(!tier) throw new DomainError('NOT_FOUND','Ticket tier not found');
      const event=await repository.findEvent(tier.eventId); if(!event||event.status!=='published') throw new DomainError('INVALID_STATE','This event is not open for waitlisting');
      if(tier.sold<tier.capacity) throw new DomainError('INVALID_STATE','Seats are currently available; book normally');
      const existing=await repository.findWaitlistEntryForUser(tierId,userId);
      if(existing&&['waiting','offered'].includes(existing.status)) throw new DomainError('INVALID_STATE','You are already on this waitlist');
      const entry={id:newId(),tierId,eventId:event.id,userId,quantity,status:'waiting',joinedAt:now().toISOString()};
      return await repository.insertWaitlistEntry(entry);
    },
    async listWaitlist(actorId) { return await repository.listWaitlistForUser(requireActor(actorId)); },
    async acceptOffer(actorId,offerId) {
      await processExpiries();
      const userId=requireActor(actorId); const current=now(); const holdUntil=new Date(current.getTime()+holdMinutes*60000).toISOString();
      const offer=await repository.findWaitlistEntry(offerId);
      if(!offer||offer.userId!==userId) throw new DomainError('NOT_FOUND','Waitlist offer not found');
      if(offer.status==='expired') throw new DomainError('INVALID_STATE','This waitlist offer has expired');
      if(offer.status!== 'offered') throw new DomainError('INVALID_STATE','This waitlist offer is not active');
      const tier=await repository.findTier(offer.tierId); const event=await repository.findEvent(offer.eventId);
      const booking={id:newId(),reference:await uniqueReference(),userId,eventId:event.id,tierId:tier.id,quantity:offer.quantity,amountCents:tier.priceCents*offer.quantity,createdAt:current.toISOString()};
      const saved=await repository.acceptWaitlistOfferAtomic(offerId,userId,current.toISOString(),holdUntil,booking);
      if(!saved) throw new DomainError('INVALID_STATE','The offer expired or is no longer available');
      return publicBooking(saved);
    },
    async processExpiries() { await processExpiries(); },
  };
}
