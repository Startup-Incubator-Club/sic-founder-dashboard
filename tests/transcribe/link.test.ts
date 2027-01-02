import { describe, expect, it } from "vitest";
import { recordingIdFrom } from "@/lib/transcribe/link";

const ID = "aca9e9ce-cb34-4e6f-9761-967c9aa0d369";

describe("recordingIdFrom", () => {
  it("takes the id out of a pasted transcript link", () => {
    expect(recordingIdFrom(`https://dashboard.startupincubatorsd.com/record/${ID}`)).toBe(ID);
    expect(recordingIdFrom(`  http://localhost:3000/record/${ID}?x=1#top `)).toBe(ID);
  });

  it("leaves a plain id alone", () => {
    expect(recordingIdFrom(ID)).toBe(ID);
    expect(recordingIdFrom("nope")).toBe("nope");
  });
});
