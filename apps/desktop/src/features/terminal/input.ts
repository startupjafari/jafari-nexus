/**
 * Serialises terminal input per session. Tauri runs commands concurrently,
 * so two quick `session_write` calls could reach the core out of order;
 * here at most one write is in flight and keystrokes typed meanwhile are
 * coalesced into the next one.
 */
export class InputQueue {
  private pending = '';
  private pendingBinary = '';
  private inflight = false;

  constructor(
    private readonly send: (data: string, binary: boolean) => Promise<void>,
    private readonly onError: (e: unknown) => void = () => {},
  ) {}

  push(data: string, binary = false) {
    if (binary) this.pendingBinary += data;
    else this.pending += data;
    void this.drain();
  }

  get idle() {
    return !this.inflight && this.pending === '' && this.pendingBinary === '';
  }

  private async drain() {
    if (this.inflight) return;
    this.inflight = true;
    try {
      while (this.pending || this.pendingBinary) {
        // Text first, then binary: within one keystroke burst xterm emits only one kind.
        if (this.pending) {
          const chunk = takeChunk(this.pending);
          this.pending = this.pending.slice(chunk.length);
          await this.send(chunk, false);
        } else {
          const chunk = this.pendingBinary;
          this.pendingBinary = '';
          await this.send(chunk, true);
        }
      }
    } catch (e) {
      this.pending = '';
      this.pendingBinary = '';
      this.onError(e);
    } finally {
      this.inflight = false;
    }
  }
}

/** Core limit is 1 MiB per write; stay well below it in UTF-8 bytes. */
export const MAX_CHUNK_CHARS = 64 * 1024;

export function takeChunk(s: string): string {
  if (s.length <= MAX_CHUNK_CHARS) return s;
  let end = MAX_CHUNK_CHARS;
  // Never split a surrogate pair.
  const code = s.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return s.slice(0, end);
}
