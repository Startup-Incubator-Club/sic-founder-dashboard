import type { SubmitOutcome } from "@/lib/intake/submit";

/** What the chat box and the paste-in form show after a send. */
export type ChatState = {
  ok?: boolean;
  outcome?: SubmitOutcome;
  message?: string;
  draftsMade?: number;
  droppedReasons?: string[];
};
