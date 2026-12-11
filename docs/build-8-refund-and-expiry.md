# Build 8 refund, expiry and waitlist policy

## Refund policy

The refund is calculated from the booking amount, in the smallest currency unit.

- Cancel 24 or more hours before `event.startsAt`: refund 100%.
- Cancel less than 24 hours before `event.startsAt` but before the event starts: refund 50%, rounded down to a whole currency unit.
- Cancel at or after `event.startsAt`: refund 0%.

Pending unpaid bookings have no payment to refund. A paid booking is marked `refunded` exactly once, and its seat is released exactly once.

## Holds and waitlists

- Unpaid bookings expire after 10 minutes.
- Waitlist seats are offered for 15 minutes.
- The oldest waiting entry for a tier receives the next available seat.
- Expired offers are marked `expired` and the next eligible entry is offered.
- Waitlist acceptance reserves the seat and creates a 10-minute pending booking in one SQLite transaction.
