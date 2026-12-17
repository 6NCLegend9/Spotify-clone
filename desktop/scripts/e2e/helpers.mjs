// Pure helpers for the Windows end-to-end check (no Electron import, so node --test can run them).

// A mono 16-bit PCM WAV with a quiet sine tone: the user's "own file" for the Your files player.
export function sineWav({ seconds = 60, sampleRate = 8000, frequency = 440 } = {}) {
  const samples = Math.round(seconds * sampleRate);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16); // PCM fmt chunk size
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32); // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) {
    buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * frequency * index) / sampleRate) * 3000), 44 + index * 2);
  }
  return buffer;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Polls until check() returns a truthy value; the error names what was awaited and the last value seen.
// abortIf() returning a message stops at once (a crashed server will not come back).
export async function waitFor(label, check, { timeout = 30_000, interval = 200, abortIf = () => "" } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  for (;;) {
    const abort = abortIf();
    if (abort) throw new Error(`Stopped waiting for ${label}: ${abort}`);
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error instanceof Error ? error.message : error;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeout} ms waiting for ${label}. Last value: ${JSON.stringify(last)?.slice(0, 600)}`);
    }
    await sleep(interval);
  }
}
