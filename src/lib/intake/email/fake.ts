/** In-memory ResendInboundClient for tests and INBOUND_EMAIL_MODE=fake. */
import { ResendInboundError, type ReceivedEmail, type ResendInboundClient } from "./client";

export class FakeResendInboundClient implements ResendInboundClient {
  readonly calls: string[] = [];
  private readonly emails = new Map<string, ReceivedEmail>();

  constructor(emails: ReceivedEmail[] = []) {
    for (const e of emails) this.emails.set(e.id, e);
  }

  add(email: ReceivedEmail): void {
    this.emails.set(email.id, email);
  }

  async getReceivedEmail(id: string): Promise<ReceivedEmail> {
    this.calls.push(id);
    const e = this.emails.get(id);
    if (!e) throw new ResendInboundError("not_found", 404, "received email not found");
    return structuredClone(e);
  }
}

/** A ReceivedEmail with sensible defaults, for tests. */
export function fakeReceivedEmail(over: Partial<ReceivedEmail> & { id: string }): ReceivedEmail {
  return {
    from: "Customer <customer@example.com>",
    to: [],
    receivedFor: [],
    subject: "",
    createdAt: "2026-12-18T18:00:00.000Z",
    text: null,
    html: null,
    authentication: { spf: "pass", dkim: "pass", dmarc: "pass" },
    attachments: [],
    ...over,
  };
}
