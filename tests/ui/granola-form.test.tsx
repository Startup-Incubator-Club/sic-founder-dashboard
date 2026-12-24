// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Granola connect form in a browser DOM, with the server actions mocked. The actions themselves
// are tested against the DB in tests/ui/connections.test.tsx.

vi.mock("@/app/(founder)/(gated)/connections/actions", () => ({
  findGranolaFoldersAction: vi.fn(),
  connectGranolaAction: vi.fn(),
  disconnectGranolaAction: vi.fn(),
}));

import { connectGranolaAction, findGranolaFoldersAction } from "@/app/(founder)/(gated)/connections/actions";
import { GranolaConnectForm } from "@/app/(founder)/(gated)/connections/GranolaForm";

const KEY = "grn_test_key_123";
const CONSENT = ["We read only the folder you pick."];
const VERSION = "granola-v1";
const keyField = () => screen.getByLabelText(/Granola API key/) as HTMLInputElement;
const sent = (fn: unknown) => vi.mocked(fn as (p: unknown, f: FormData) => unknown).mock.calls[0][1] as FormData;

beforeEach(() => {
  vi.mocked(findGranolaFoldersAction).mockReset();
  vi.mocked(connectGranolaAction).mockReset();
});
afterEach(cleanup);

async function stepOne() {
  vi.mocked(findGranolaFoldersAction).mockResolvedValue({ ok: true, folders: [{ id: "f1", name: "Interviews" }] });
  render(<GranolaConnectForm consent={CONSENT} consentVersion={VERSION} />);
  fireEvent.change(keyField(), { target: { value: KEY } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Find my folders" })));
  expect(sent(findGranolaFoldersAction).get("apiKey")).toBe(KEY);
  await screen.findByRole("button", { name: "Connect Granola" });
}

describe("Granola connect form", () => {
  it("keeps the typed key after step 1 and sends it with the folder and consent in step 2", async () => {
    await stepOne();
    expect(keyField().value).toBe(KEY);
    vi.mocked(connectGranolaAction).mockResolvedValue({ ok: true, message: "Connected." });
    fireEvent.change(screen.getByLabelText(/Folder with your customer interviews/), { target: { value: "f1" } });
    fireEvent.click(screen.getByLabelText("I have read this and agree."));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Connect Granola" })));
    expect(connectGranolaAction).toHaveBeenCalledTimes(1);
    const f = sent(connectGranolaAction);
    expect(f.get("apiKey")).toBe(KEY);
    expect(f.get("folderId")).toBe("f1");
    expect(f.get("consent")).toBe(VERSION);
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "Connected.");
  });

  it("shows a visible message instead of silently failing when a field is missing", async () => {
    render(<GranolaConnectForm consent={CONSENT} consentVersion={VERSION} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Find my folders" })));
    expect(screen.getByRole("alert").textContent).toBe("Paste your Granola API key first.");
    expect(findGranolaFoldersAction).not.toHaveBeenCalled();
    cleanup();

    await stepOne();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Connect Granola" })));
    expect(screen.getByRole("alert").textContent).toBe("Pick the folder with your customer interviews.");
    fireEvent.change(screen.getByLabelText(/Folder with your customer interviews/), { target: { value: "f1" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Connect Granola" })));
    expect(screen.getByRole("alert").textContent).toBe("Tick the box to agree before connecting.");
    expect(connectGranolaAction).not.toHaveBeenCalled();
  });

  it("shows the server's message when step 2 fails", async () => {
    await stepOne();
    vi.mocked(connectGranolaAction).mockResolvedValue({ ok: false, message: "Granola did not accept that key." });
    fireEvent.change(screen.getByLabelText(/Folder with your customer interviews/), { target: { value: "f1" } });
    fireEvent.click(screen.getByLabelText("I have read this and agree."));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Connect Granola" })));
    expect((await screen.findByRole("alert")).textContent).toBe("Granola did not accept that key.");
    expect(keyField().value).toBe(KEY);
  });
});
