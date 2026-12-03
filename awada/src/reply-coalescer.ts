import type { InboundEvent } from "./redis-types.js";
import { awadaConversationKey } from "./policy.js";

type Ticket = { eventId: string; sequence: number; signal?: AbortSignal; finished: boolean };

/** Keep generated answers in the native transcript; suppress only their unsent channel copy. */
export function createAwadaReplyCoalescer() {
  const peers = new Map<string, Set<Ticket>>();
  let sequence = 0;
  const keyFor = (event: InboundEvent) =>
    JSON.stringify([awadaConversationKey(event), event.meta.user_id_external]);
  return {
    track(event: InboundEvent, signal?: AbortSignal) {
      const key = keyFor(event);
      const tickets = peers.get(key) ?? new Set<Ticket>();
      const ticket: Ticket = {
        eventId: event.event_id,
        sequence: sequence++,
        signal,
        finished: false,
      };
      tickets.add(ticket);
      peers.set(key, tickets);
      return {
        successorEventId: () =>
          [...tickets].findLast(
            (next) =>
              next.sequence > ticket.sequence &&
              next.eventId !== ticket.eventId &&
              !next.signal?.aborted,
          )?.eventId,
        release: () => {
          ticket.finished = true;
          // A newer turn can finish before a timed-out predecessor. Keep its marker until both settle.
          if ([...tickets].every((entry) => entry.finished)) peers.delete(key);
        },
        discard: () => {
          tickets.delete(ticket);
          if ([...tickets].every((entry) => entry.finished)) peers.delete(key);
        },
      };
    },
  };
}
