export function verifyMinisignSignature(
  pubkeyB64: string,
  sigB64: string,
  data: Uint8Array
): { ok: boolean; alg: string; keyIdHex: string };

export function formatReleaseNotes(
  gitLogOutput: string,
  version: string,
  meta?: { commit?: string; pubkeyId?: string }
): string;
