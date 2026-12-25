// Shared with the browser recorder: plain constants only, no server imports.

/** Length cap per recording: 60 minutes (about 29 MB at 64 kbps, under the 50 MB file limit). */
export const RECORDING_MAX_SECONDS = 3600;

/** Bitrate asked of the browser's recorder. */
export const RECORDING_BITS_PER_SECOND = 64_000;

/** What each failure code means to a founder. */
export const RECORDING_ERROR_LABELS: Record<string, string> = {
  bad_key: "Deepgram key rejected",
  no_credit: "Deepgram account out of credit",
  timeout: "Deepgram took too long",
  failed: "transcription failed",
  no_key: "no Deepgram key saved",
  no_audio: "the audio never finished uploading",
};
