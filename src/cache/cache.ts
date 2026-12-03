export class Cache {
  private entries = new Map<string, { value: unknown; fetchedAt: number; bytes: number }>();
  private bytes = 0;
  constructor(
    private ttl = 60_000,
    private max = 256,
    private maxBytes = 16 * 1024 * 1024,
  ) {}
  private delete(key: string) {
    this.bytes -= this.entries.get(key)?.bytes ?? 0;
    this.entries.delete(key);
  }
  get(key: string) {
    const entry = this.entries.get(key);
    if (entry && Date.now() - entry.fetchedAt < this.ttl) return entry;
    this.delete(key);
    return undefined;
  }
  set(key: string, value: unknown) {
    this.delete(key);
    const bytes = Buffer.byteLength(JSON.stringify(value) ?? 'null');
    if (bytes > this.maxBytes) return;
    while (this.entries.size >= this.max || this.bytes + bytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) return;
      this.delete(oldest);
    }
    this.entries.set(key, { value, fetchedAt: Date.now(), bytes });
    this.bytes += bytes;
  }
  clear() {
    this.entries.clear();
    this.bytes = 0;
  }
}
