import { describe,it } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createBookingService, calculateRefund } from '../src/services/bookingService.js';
import { DomainError } from '../src/domain/errors.js';

function gateway() { return { async charge({amountCents,idempotencyKey}) { return {status:'succeeded',chargeId:`ch_${idempotencyKey}`}; } }; }
async function fixture({now=()=>new Date('2027-04-01T10:00:00Z'),holdMinutes=10,offerMinutes=15}={}) {
  const repository=createMemoryRepository();
  await repository.insertUser({id:'organizer',name:'Organizer',email:'org@test.com',role:'organizer'});
  await repository.insertEvent({id:'event',organizerId:'organizer',title:'Test Event',city:'Lagos',venue:'Hall',startsAt:'2027-05-01T10:00:00Z',status:'published'});
  await repository.insertTier({id:'tier',eventId:'event',name:'General',priceCents:10000,capacity:2,sold:0});
  const service=createBookingService({repository,paymentGateway:gateway(),now,holdMinutes,offerMinutes});
  return {repository,service};
}

describe('Build 8 refunds and cancellation',()=>{
 it('calculates the documented full, partial and no-refund cases',()=>{
  assert.equal(calculateRefund(10000,'2027-05-01T10:00:00Z','2027-04-07T10:00:00Z').refundCents,10000);
  assert.equal(calculateRefund(10001,'2027-05-01T10:00:00Z','2027-04-30T10:01:00Z').refundCents,5000);
  assert.equal(calculateRefund(10000,'2027-05-01T10:00:00Z','2027-05-01T10:00:00Z').refundCents,0);
 });
 it('cancels a paid booking once, refunds in whole cents and releases the seat once',async()=>{
  const {repository,service}=await fixture();
  const booking=await service.book('attendee',{tierId:'tier',quantity:1});
  await service.pay('attendee',booking.reference,{paymentToken:'tok_success'});
  const cancelled=await service.cancel('attendee',booking.reference);
  assert.equal(cancelled.status,'refunded');
  assert.equal(cancelled.refundCents,10000);
  assert.equal((await repository.findTier('tier')).sold,0);
  await assert.rejects(()=>service.cancel('attendee',booking.reference),e=>e.code==='INVALID_TRANSITION');
  assert.equal((await repository.findTier('tier')).sold,0);
 });
 it('cancels unpaid bookings without a refund and marks the hold cancelled',async()=>{
  const {repository,service}=await fixture();
  const booking=await service.book('attendee',{tierId:'tier',quantity:1});
  const cancelled=await service.cancel('attendee',booking.reference);
  assert.equal(cancelled.status,'cancelled');
  assert.equal(cancelled.refundCents,undefined);
  assert.equal((await repository.findTier('tier')).sold,0);
 });
});

describe('Build 8 waitlist and expiry',()=>{
 it('offers sold-out seats to waitlisted users in join order',async()=>{
  let clock=new Date('2027-04-01T10:00:00Z');
  const {repository,service}=await fixture({now:()=>clock});
  await repository.reserveSeats('tier',2);
  await repository.insertUser({id:'first',name:'First',email:'first@test.com',role:'attendee'});
  await repository.insertUser({id:'second',name:'Second',email:'second@test.com',role:'attendee'});
  clock=new Date('2027-04-01T10:00:00Z');
  const a=await service.joinWaitlist('first',{tierId:'tier',quantity:1});
  clock=new Date('2027-04-01T10:01:00Z');
  const b=await service.joinWaitlist('second',{tierId:'tier',quantity:1});
  await repository.releaseSeats('tier',1);
  await service.processExpiries();
  const entries=await repository.listWaitlistForTier('tier');
  assert.equal(entries.find(e=>e.id===a.id).status,'offered');
  assert.equal(entries.find(e=>e.id===b.id).status,'waiting');
 });
 it('expires a waitlist offer and passes the seat to the next user',async()=>{
  let clock=new Date('2027-04-01T10:00:00Z');
  const {repository,service}=await fixture({now:()=>clock,offerMinutes:15});
  await repository.reserveSeats('tier',2);
  await repository.insertUser({id:'first',name:'First',email:'first@test.com',role:'attendee'});
  await repository.insertUser({id:'second',name:'Second',email:'second@test.com',role:'attendee'});
  const a=await service.joinWaitlist('first',{tierId:'tier',quantity:1});
  const b=await service.joinWaitlist('second',{tierId:'tier',quantity:1});
  await repository.releaseSeats('tier',1);
  await service.processExpiries();
  clock=new Date('2027-04-01T10:16:00Z');
  await service.processExpiries();
  const entries=await repository.listWaitlistForTier('tier');
  assert.equal(entries.find(e=>e.id===a.id).status,'expired');
  assert.equal(entries.find(e=>e.id===b.id).status,'offered');
 });
 it('expires unpaid bookings and releases their seats automatically',async()=>{
  let clock=new Date('2027-04-01T10:00:00Z');
  const {repository,service}=await fixture({now:()=>clock});
  const booking=await service.book('attendee',{tierId:'tier',quantity:1});
  assert.equal((await repository.findTier('tier')).sold,1);
  clock=new Date('2027-04-01T10:11:00Z');
  await service.processExpiries();
  assert.equal((await repository.findBookingByReference(booking.reference)).status,'cancelled');
  assert.equal((await repository.findTier('tier')).sold,0);
  await assert.rejects(()=>service.pay('attendee',booking.reference,{paymentToken:'tok_success'}),e=>e.code==='INVALID_TRANSITION');
 });
 it('waitlist acceptance creates exactly one seat allocation',async()=>{
  let clock=new Date('2027-04-01T10:00:00Z');
  const {repository,service}=await fixture({now:()=>clock});
  await repository.reserveSeats('tier',2);
  await repository.insertUser({id:'user',name:'User',email:'user@test.com',role:'attendee'});
  const offerEntry=await service.joinWaitlist('user',{tierId:'tier',quantity:1});
  await repository.releaseSeats('tier',1);
  await service.processExpiries();
  const pending=await service.acceptOffer('user',offerEntry.id);
  assert.equal((await repository.findTier('tier')).sold,2);
  assert.equal(pending.status,'pending');
  await assert.rejects(()=>service.acceptOffer('user',offerEntry.id),e=>e.code==='INVALID_STATE');
  assert.equal((await repository.findTier('tier')).sold,2);
 });
});

describe('Build 8 concurrency and failures',()=>{
 it('does not oversell when two bookings request the final seat concurrently',async()=>{
  const {repository,service}=await fixture();
  await repository.findTier('tier');
  const results=await Promise.allSettled([
    service.book('attendee-a',{tierId:'tier',quantity:2}),
    service.book('attendee-b',{tierId:'tier',quantity:2}),
  ]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal((await repository.findTier('tier')).sold,2);
 });
 it('rejects duplicate waitlist entries and waitlisting with available seats',async()=>{
  const {repository,service}=await fixture();
  await repository.insertUser({id:'u',name:'U',email:'u@test.com',role:'attendee'});
  await assert.rejects(()=>service.joinWaitlist('u',{tierId:'tier',quantity:1}),e=>e.code==='INVALID_STATE');
  await repository.reserveSeats('tier',2);
  await service.joinWaitlist('u',{tierId:'tier',quantity:1});
  await assert.rejects(()=>service.joinWaitlist('u',{tierId:'tier',quantity:1}),e=>e.code==='INVALID_STATE');
 });
});
