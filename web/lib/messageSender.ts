import type { Channel } from "./outreachCore";

/**
 * The one place an email or text provider plugs in. None is set up, so sending is off: notices are recorded as Not Sent
 * and nobody is contacted. To turn it on, have `messageSender` return a sender for the provider. Notices recorded before
 * then are never sent, as nothing reads them again, and demo customers are never written to (see notifyCustomers).
 */
export interface OutgoingMessage { channel: Channel; recipient: string; subject: string | null; body: string }
/** Sends one message. A refusal by the provider is an answer, with its reason; only a fault is thrown. */
export type MessageSender = (message: OutgoingMessage) => Promise<{ sent: true } | { sent: false; problem: string }>;

export const messageSender = (): MessageSender | null => null;
