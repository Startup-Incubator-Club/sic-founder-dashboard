import { sourceMode } from "../mode";
import { GranolaError, GranolaHttpClient, type GranolaClient } from "./client";
import { FakeGranola, fakeNote } from "./fake";

/**
 * The Granola client for one team's key, chosen by GRANOLA_MODE (design doc, "Env vars"):
 * `real` calls https://public-api.granola.ai/v1, `fake` uses one in-memory FakeGranola per server
 * process (never on Vercel: sourceMode throws there), and `off` (unset or anything else) throws.
 * Callers check the mode first and answer "not switched on" before they get here.
 */

export type GranolaFactory = (apiKey: string) => GranolaClient;

/** Ids follow Granola's patterns: `fol_` / `not_` plus 14 letters or digits. */
export const DEMO_FOLDER_ID = "fol_DEMOINTERVIEWS";
export const DEMO_NOTE_ID = "not_DEMONOTE000001";
/** The demo note's meeting time: Dec 18, 2026, 10:00 Pacific. */
export const DEMO_NOTE_CREATED_AT = "2026-12-18T18:00:00Z";

/** What the fake accepts as a key: Granola keys start "grn_". Anything else is a 401, like the API. */
const FAKE_KEY = /^grn_[A-Za-z0-9_-]{4,200}$/;

function demoGranola(): FakeGranola {
  return new FakeGranola({
    folders: [
      { id: DEMO_FOLDER_ID, name: "Interviews", parent_folder_id: null },
      { id: "fol_DEMOPERSONAL01", name: "Personal", parent_folder_id: null },
    ],
    notes: [
      fakeNote({
        id: DEMO_NOTE_ID,
        title: "Call with a clinic manager",
        // A past date inside the log window (2026-01-01 to tomorrow), so the demo draft's date is
        // filled in from the note, as a real note's would be. fakeNote's default date is in 2027,
        // which is outside the window and left the demo draft's date blank.
        created_at: DEMO_NOTE_CREATED_AT,
        updated_at: DEMO_NOTE_CREATED_AT,
        folderIds: [DEMO_FOLDER_ID],
        private_notes_text:
          "Spoke with Dana, nurse manager at a small clinic. She re-enters every shift schedule by hand.",
        transcript: [
          { speaker: "microphone", text: "How do you build the shift schedule today?" },
          { speaker: "speaker", text: "I type every shift into two systems by hand, every Sunday night." },
        ],
      }),
    ],
  });
}

// globalThis, not a module variable: Next can load this module more than once per process
// (route handlers and server actions), and a connect must see the same fake as the webhook.
const KEY = Symbol.for("sic.intake.fakeGranola");
type Holder = { [KEY]?: FakeGranola };

/** The process-wide fake (seeded with a demo "Interviews" folder and one note on first use). */
export function fakeGranola(): FakeGranola {
  const g = globalThis as Holder;
  g[KEY] ??= demoGranola();
  return g[KEY];
}

/** Tests: replace the process-wide fake (null resets it to the demo seed on next use). */
export function setFakeGranola(f: FakeGranola | null): void {
  const g = globalThis as Holder;
  if (f) g[KEY] = f;
  else delete g[KEY];
}

/** A key-checking view of the fake: a malformed key fails every call with 401, as the API would. */
function fakeFor(apiKey: string): GranolaClient {
  const fake = fakeGranola();
  if (FAKE_KEY.test(apiKey)) return fake;
  const refuse = async (): Promise<never> => {
    throw new GranolaError("auth", "Granola: API key rejected (401)", 401);
  };
  return { listFolders: refuse, listNotes: refuse, getNote: refuse, createWebhook: refuse, deleteWebhook: refuse };
}

export function granolaFromEnv(apiKey: string, env: NodeJS.ProcessEnv = process.env): GranolaClient {
  const mode = sourceMode("GRANOLA_MODE", env);
  if (mode === "real") return new GranolaHttpClient(apiKey, (url, init) => fetch(url, init));
  if (mode === "fake") return fakeFor(apiKey);
  throw new Error("Granola is not switched on (GRANOLA_MODE)");
}
