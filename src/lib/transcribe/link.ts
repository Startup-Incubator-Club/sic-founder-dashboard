/** The recording's id from a pasted transcript link (/record/<id>). Anything else comes back as it was. */
export function recordingIdFrom(ref: string): string {
  return /\/record\/([0-9a-f-]{36})(?![0-9a-f-])/i.exec(ref)?.[1] ?? ref;
}
