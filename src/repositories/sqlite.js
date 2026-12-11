import { openDatabase } from '../db/connection.js';

const withoutNulls = r => r && Object.fromEntries(Object.entries(r).filter(([,v])=>v!==null&&v!==undefined));
const toUser = r => r && ({id:r.id,name:r.name,email:r.email,role:r.role,passwordHash:r.password_hash});
const toEvent = r => r && ({id:r.id,organizerId:r.organizer_id,title:r.title,city:r.city,venue:r.venue,startsAt:r.starts_at,status:r.status});
const toTier = r => r && ({id:r.id,eventId:r.event_id,name:r.name,priceCents:r.price_cents,capacity:r.capacity,sold:r.sold});
const toBooking = r => r && withoutNulls({id:r.id,reference:r.reference,userId:r.user_id,eventId:r.event_id,tierId:r.tier_id,quantity:r.quantity,amountCents:r.amount_cents,status:r.status,chargeId:r.charge_id,createdAt:r.created_at,paidAt:r.paid_at,cancelledAt:r.cancelled_at,holdUntil:r.hold_until,refundCents:r.refund_cents,refundPolicy:r.refund_policy,refundedAt:r.refunded_at});
const toWaitlist = r => r && ({id:r.id,tierId:r.tier_id,eventId:r.event_id,userId:r.user_id,quantity:r.quantity,status:r.status,joinedAt:r.joined_at,offeredAt:r.offered_at,offerExpiresAt:r.offer_expires_at,bookingReference:r.booking_reference});

export function createSqliteRepository({ path, db = openDatabase(path) } = {}) {
  const addColumn = (table, name, definition) => {
    const columns=db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name);
    if(!columns.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
  };
  addColumn('users','password_hash','password_hash TEXT');
  addColumn('bookings','hold_until','hold_until TEXT');
  addColumn('bookings','refund_cents','refund_cents INTEGER NOT NULL DEFAULT 0');
  addColumn('bookings','refund_policy','refund_policy TEXT');
  addColumn('bookings','refunded_at','refunded_at TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS waitlist_entries (
    id TEXT PRIMARY KEY, tier_id TEXT NOT NULL REFERENCES ticket_tiers(id) ON DELETE CASCADE,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id), quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 10),
    status TEXT NOT NULL CHECK(status IN ('waiting','offered','accepted','expired','cancelled')),
    joined_at TEXT NOT NULL, offered_at TEXT, offer_expires_at TEXT, booking_reference TEXT,
    UNIQUE(tier_id,user_id)
  ); CREATE INDEX IF NOT EXISTS waitlist_tier_joined ON waitlist_entries(tier_id,status,joined_at);`);

  const q={
    ensureUser:db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)'),
    insertUser:db.prepare('INSERT INTO users (id,name,email,role,password_hash) VALUES (?,?,?,?,?)'),
    findUserByEmail:db.prepare('SELECT * FROM users WHERE email=?'), findUserById:db.prepare('SELECT * FROM users WHERE id=?'),
    insertEvent:db.prepare('INSERT INTO events (id,organizer_id,title,city,venue,starts_at,status) VALUES (?,?,?,?,?,?,?)'),
    findEvent:db.prepare('SELECT * FROM events WHERE id=?'), updateEvent:db.prepare('UPDATE events SET title=?,city=?,venue=?,starts_at=?,status=? WHERE id=?'),
    listEvents:db.prepare('SELECT * FROM events ORDER BY rowid'),
    insertTier:db.prepare('INSERT INTO ticket_tiers (id,event_id,name,price_cents,capacity,sold) VALUES (?,?,?,?,?,?)'),
    findTier:db.prepare('SELECT * FROM ticket_tiers WHERE id=?'), updateTier:db.prepare('UPDATE ticket_tiers SET name=?,price_cents=?,capacity=?,sold=? WHERE id=?'),
    listTiers:db.prepare('SELECT * FROM ticket_tiers WHERE event_id=? ORDER BY rowid'),
    reserveSeats:db.prepare('UPDATE ticket_tiers SET sold=sold+? WHERE id=? AND sold+?<=capacity'),
    releaseSeats:db.prepare('UPDATE ticket_tiers SET sold=sold-? WHERE id=? AND sold>=?'),
    insertBooking:db.prepare('INSERT INTO bookings (id,reference,user_id,event_id,tier_id,quantity,amount_cents,status,charge_id,created_at,paid_at,cancelled_at,hold_until,refund_cents,refund_policy,refunded_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'),
    findBooking:db.prepare('SELECT * FROM bookings WHERE reference=?'), listBookings:db.prepare('SELECT * FROM bookings WHERE user_id=? ORDER BY created_at DESC'),
    updateBooking:db.prepare('UPDATE bookings SET status=?,charge_id=?,paid_at=?,cancelled_at=?,hold_until=?,refund_cents=?,refund_policy=?,refunded_at=? WHERE reference=?'),
    insertWaitlist:db.prepare('INSERT INTO waitlist_entries (id,tier_id,event_id,user_id,quantity,status,joined_at,offered_at,offer_expires_at,booking_reference) VALUES (?,?,?,?,?,?,?,?,?,?)'),
    findWaitlist:db.prepare('SELECT * FROM waitlist_entries WHERE id=?'), findWaitlistForUser:db.prepare('SELECT * FROM waitlist_entries WHERE tier_id=? AND user_id=?'),
    listWaitlistTier:db.prepare('SELECT * FROM waitlist_entries WHERE tier_id=? AND (? IS NULL OR status=?) ORDER BY joined_at ASC'),
    listWaitlistUser:db.prepare('SELECT * FROM waitlist_entries WHERE user_id=? ORDER BY joined_at ASC'),
    updateWaitlist:db.prepare('UPDATE waitlist_entries SET status=?,offered_at=?,offer_expires_at=?,booking_reference=? WHERE id=?'),
  };
  const findEvent=id=>toEvent(q.findEvent.get(id)); const findTier=id=>toTier(q.findTier.get(id)); const findBooking=ref=>toBooking(q.findBooking.get(ref));
  const transaction = fn => (...args) => {
    db.exec('BEGIN');
    try { const result=fn(...args); db.exec('COMMIT'); return result; }
    catch(error) { db.exec('ROLLBACK'); throw error; }
  };
  return {
    async insertUser(u){q.insertUser.run(u.id,u.name,u.email,u.role,u.passwordHash);return toUser(q.findUserById.get(u.id));},
    async findUserByEmail(email){return toUser(q.findUserByEmail.get(email));}, async findUserById(id){return toUser(q.findUserById.get(id));},
    async insertEvent(e){q.ensureUser.run(e.organizerId);q.insertEvent.run(e.id,e.organizerId,e.title,e.city,e.venue,e.startsAt,e.status);return findEvent(e.id);},
    async findEvent(id){return findEvent(id);}, async updateEvent(e){q.updateEvent.run(e.title,e.city,e.venue,e.startsAt,e.status,e.id);return findEvent(e.id);},
    async listEvents(){return q.listEvents.all().map(toEvent)},
    async insertTier(t){q.insertTier.run(t.id,t.eventId,t.name,t.priceCents,t.capacity,t.sold);return findTier(t.id);},
    async findTier(id){return findTier(id);}, async updateTier(t){q.updateTier.run(t.name,t.priceCents,t.capacity,t.sold,t.id);return findTier(t.id);},
    async listTiersForEvent(id){return q.listTiers.all(id).map(toTier);},
    async reserveSeats(id,n){return q.reserveSeats.run(n,id,n).changes===1;}, async releaseSeats(id,n){return q.releaseSeats.run(n,id,n).changes===1;},
    async insertBooking(b){q.ensureUser.run(b.userId);q.insertBooking.run(b.id,b.reference,b.userId,b.eventId,b.tierId,b.quantity,b.amountCents,b.status,b.chargeId??null,b.createdAt,b.paidAt??null,b.cancelledAt??null,b.holdUntil??null,b.refundCents??0,b.refundPolicy??null,b.refundedAt??null);return findBooking(b.reference);},
    async findBookingByReference(ref){return findBooking(ref);}, async listBookingsForUser(id){return q.listBookings.all(id).map(toBooking);},
    async updateBooking(b){q.updateBooking.run(b.status,b.chargeId??null,b.paidAt??null,b.cancelledAt??null,b.holdUntil??null,b.refundCents??0,b.refundPolicy??null,b.refundedAt??null,b.reference);return findBooking(b.reference);},
    async insertWaitlistEntry(e){q.insertWaitlist.run(e.id,e.tierId,e.eventId,e.userId,e.quantity,e.status,e.joinedAt,e.offeredAt??null,e.offerExpiresAt??null,e.bookingReference??null);return toWaitlist(q.findWaitlist.get(e.id));},
    async findWaitlistEntry(id){return toWaitlist(q.findWaitlist.get(id));}, async findWaitlistEntryForUser(tierId,userId){return toWaitlist(q.findWaitlistForUser.get(tierId,userId));},
    async listWaitlistForTier(tierId,status){return q.listWaitlistTier.all(tierId,status??null,status??null).map(toWaitlist);},
    async listWaitlistForUser(userId){return q.listWaitlistUser.all(userId).map(toWaitlist);},
    async updateWaitlistEntry(e){q.updateWaitlist.run(e.status,e.offeredAt??null,e.offerExpiresAt??null,e.bookingReference??null,e.id);return toWaitlist(q.findWaitlist.get(e.id));},
    cancelBookingAtomic: transaction((reference,cancelledAt)=>{
      const b=q.findBooking.get(reference); if(!b||b.status==='cancelled'||b.status==='refunded') return null;
      const tier=q.findTier.get(b.tier_id); if(!tier||tier.sold<b.quantity) return null;
      q.releaseSeats.run(b.quantity,b.tier_id,b.quantity);
      const status=b.status==='paid'?'refunded':'cancelled';
      q.updateBooking.run(status,b.charge_id,b.paid_at,cancelledAt,b.hold_until,b.refund_cents,b.refund_policy,b.refunded_at,reference);
      return findBooking(reference);
    }),
    expirePendingAtomic: transaction((now)=>{
      const changed=[]; const rows=db.prepare("SELECT * FROM bookings WHERE status='pending' AND hold_until IS NOT NULL AND hold_until<=?").all(now);
      for(const b of rows){q.releaseSeats.run(b.quantity,b.tier_id,b.quantity);q.updateBooking.run('cancelled',b.charge_id,b.paid_at,now,b.hold_until,b.refund_cents,b.refund_policy,b.refunded_at,b.reference);changed.push(findBooking(b.reference));}
      return changed;
    }),
    acceptWaitlistOfferAtomic: transaction((offerId,userId,now,holdUntil,booking)=>{
      const offer=q.findWaitlist.get(offerId); if(!offer||offer.user_id!==userId||offer.status!=='offered'||!offer.offer_expires_at||offer.offer_expires_at<=now)return null;
      const tier=q.findTier.get(offer.tier_id); if(!tier||tier.sold+offer.quantity>tier.capacity)return null;
      q.reserveSeats.run(offer.quantity,offer.tier_id,offer.quantity);
      q.insertBooking.run(booking.id,booking.reference,booking.userId,booking.eventId,booking.tierId,booking.quantity,booking.amountCents,'pending',null,booking.createdAt,null,null,holdUntil,0,null,null);
      q.updateWaitlist.run('accepted',offer.offered_at,offer.offer_expires_at,booking.reference,offerId);
      return findBooking(booking.reference);
    }),
    close(){if(db.isOpen)db.close();}
  };
}
