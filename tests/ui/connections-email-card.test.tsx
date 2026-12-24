// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The email card's client component with the server actions mocked. The bug this guards against
// (P5 review, blocker 1): create revalidates /connections, the refreshed page swaps the card from
// "not set up" to "on" in the same response, and the address, which only the action's answer holds,
// was lost with the unmounted form. The actions themselves are tested against the DB in
// tests/ui/connections-email.test.tsx and tests/intake/inbound-email.test.ts.

vi.mock("@/app/(founder)/(gated)/connections/email-actions", () => ({
  createEmailAddressAction: vi.fn(),
  rotateEmailAddressAction: vi.fn(),
  disconnectEmailAction: vi.fn(),
  dismissEmailConfirmationAction: vi.fn(),
}));

import {
  createEmailAddressAction,
  disconnectEmailAction,
  rotateEmailAddressAction,
} from "@/app/(founder)/(gated)/connections/email-actions";
import { EmailForwardingCard } from "@/app/(founder)/(gated)/connections/EmailForm";

const ADDRESS = `t-${"k".repeat(32)}@in.sic.example`;
const CONSENT = ["Line one.", "Line two."];

const card = (live: boolean) => (
  <EmailForwardingCard
    live={live}
    on
    consent={CONSENT}
    consentVersion="email-v1"
    details={<p>{live ? "On." : "Not set up."}</p>}
  />
);

beforeEach(() => {
  vi.mocked(createEmailAddressAction).mockReset();
  vi.mocked(rotateEmailAddressAction).mockReset();
  vi.mocked(disconnectEmailAction).mockReset();
});
afterEach(cleanup);

describe("email forwarding card", () => {
  it("shows the new address after create, also once the refreshed page turns the card to 'on'", async () => {
    vi.mocked(createEmailAddressAction).mockResolvedValue({ ok: true, address: ADDRESS, message: "Here is your address." });
    const { rerender } = render(card(false));
    fireEvent.click(screen.getByLabelText("I have read this and agree."));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create my address" })));

    expect(createEmailAddressAction).toHaveBeenCalledTimes(1);
    const sent = vi.mocked(createEmailAddressAction).mock.calls[0][1] as FormData;
    expect(sent.get("consent")).toBe("email-v1");
    expect(screen.getByText(ADDRESS)).toBeTruthy();

    // What revalidatePath sends back in the same response: the "on" branch.
    rerender(card(true));
    expect(screen.getByText("On.")).toBeTruthy();
    expect(screen.getByText(ADDRESS)).toBeTruthy();
    expect(screen.getByText("Here is your address.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create my address" })).toBeNull();

    // Gone once the founder says it is saved.
    fireEvent.click(screen.getByRole("button", { name: "I've saved it" }));
    expect(screen.queryByText(ADDRESS)).toBeNull();
  });

  it("before the refreshed page arrives, the create form is already hidden", async () => {
    vi.mocked(createEmailAddressAction).mockResolvedValue({ ok: true, address: ADDRESS, message: "Here is your address." });
    render(card(false));
    fireEvent.click(screen.getByLabelText("I have read this and agree."));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create my address" })));
    expect(screen.getByText(ADDRESS)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create my address" })).toBeNull();
  });

  it("a failed create keeps the form and shows the reason", async () => {
    vi.mocked(createEmailAddressAction).mockResolvedValue({ ok: false, message: "Your team already has an address." });
    render(card(false));
    fireEvent.click(screen.getByLabelText("I have read this and agree."));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create my address" })));
    expect(screen.getByRole("alert").textContent).toBe("Your team already has an address.");
    expect(screen.getByRole("button", { name: "Create my address" })).toBeTruthy();
  });

  it("keeps the 'drafts deleted' message after disconnect turns the card back to 'not set up'", async () => {
    const message = "Turned off. Your address stopped working and 2 unconfirmed drafts from email deleted.";
    vi.mocked(disconnectEmailAction).mockResolvedValue({ ok: true, message });
    const { rerender } = render(card(true));
    fireEvent.click(screen.getByLabelText("Yes, turn off email forwarding."));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Turn off email forwarding" })));
    rerender(card(false));
    expect(screen.getByText("Not set up.")).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create my address" })).toBeTruthy();
  });

  it("rotate shows the new address", async () => {
    vi.mocked(rotateEmailAddressAction).mockResolvedValue({ ok: true, address: ADDRESS, message: "New address made." });
    const { rerender } = render(card(true));
    fireEvent.click(screen.getByLabelText("Yes, turn off the old address."));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Rotate address" })));
    rerender(card(true));
    expect(screen.getByText(ADDRESS)).toBeTruthy();
    expect((vi.mocked(rotateEmailAddressAction).mock.calls[0][1] as FormData).get("confirm")).toBe("yes");
  });
});
