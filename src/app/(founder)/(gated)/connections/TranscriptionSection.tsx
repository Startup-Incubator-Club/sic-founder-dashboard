import type { Ctx } from "@/lib/data/ctx";
import { teamHasKey } from "@/lib/transcribe/keys";
import { TranscriptionForm } from "./TranscriptionForm";

/** The team's Deepgram key for transcribing recordings: saved, replaced or removed, never shown. */
export async function TranscriptionSection({ ctx, teamId }: { ctx: Ctx; teamId: string }) {
  const hasKey = await teamHasKey(ctx, teamId);
  return (
    <section>
      <h2>Transcription</h2>
      <p>
        Recordings on the Record page are transcribed by Deepgram on your team&apos;s own Deepgram account. The team
        shares one key; any founder on the team can save, replace or remove it.
      </p>
      <p>
        <strong>{hasKey ? "Your team has a Deepgram key." : "No Deepgram key yet. The Record button appears once one is saved."}</strong>
      </p>
      <ol>
        <li>Sign in to your team&apos;s Deepgram account at console.deepgram.com.</li>
        <li>API Keys → Create a new API key (the Member role is enough).</li>
        <li>Paste it below. It is stored encrypted and never shown again.</li>
      </ol>
      <p className="muted">
        Deepgram may use audio it receives to improve its models (its Model Improvement Program). The hub does not opt
        out for you, because Deepgram says opting out can change pricing. Ask SIC if your team needs to opt out.
      </p>
      <TranscriptionForm hasKey={hasKey} />
    </section>
  );
}
