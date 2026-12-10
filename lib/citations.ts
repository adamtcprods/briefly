export type Source = { id: string; documentId: string; filename: string; page: number };
// Retain incomplete markers across provider token boundaries; only server-issued IDs are emitted.
export class CitationFilter {
  private pending = '';
  used = new Set<string>();
  constructor(private sources: Source[]) {}
  push(input: string, final = false): string {
    this.pending += input;
    let out = '';
    while (this.pending) {
      const start = this.pending.indexOf('[[');
      if (start < 0) {
        const keep = !final && this.pending.endsWith('[') ? 1 : 0;
        out += this.pending.slice(0, this.pending.length - keep);
        this.pending = keep ? '[' : '';
        break;
      }
      out += this.pending.slice(0, start);
      this.pending = this.pending.slice(start);
      const end = this.pending.indexOf(']]');
      const next = this.pending.indexOf('[[', 2);
      if (next >= 0 && (end < 0 || next < end)) {
        out += this.pending.slice(0, next);
        this.pending = this.pending.slice(next);
        continue;
      }
      if (end < 0) {
        if (final) {
          if (this.pending.length > 20) out += this.pending;
          this.pending = '';
        } else if (this.pending.length > 80) {
          out += this.pending.slice(0, 2);
          this.pending = this.pending.slice(2);
          continue;
        }
        break;
      }
      const id = this.pending.slice(2, end);
      if (this.sources.some(s => s.id === id)) { this.used.add(id); out += `[[${id}]]`; }
      else if (end > 22) out += this.pending.slice(0, end + 2);
      this.pending = this.pending.slice(end + 2);
    }
    return out;
  }
}
