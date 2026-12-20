interface Reference {
  slot: number;
  confidence: number | null;
}

interface Support {
  segmentKey: string;
  segment: Record<string, any> | null;
  references: Reference[];
}

export class Grounding {
  private readonly slots: Array<number | null> = [];
  private readonly sources: Array<Record<string, any>> = [];
  private readonly sourceKeys = new Map<string, number>();
  private readonly queries = new Set<string>();
  private readonly supports: Support[] = [];
  private readonly emitted = new Map<string, Set<number>>();
  private entryPoint: Record<string, any> | null = null;

  get sourceCount(): number {
    return this.sources.length;
  }

  add(wire: any[]): Record<string, any> | null {
    const startingSource = this.sources.length;
    const startingQuery = this.queries.size;

    const rendered = typeof wire[0]?.[0] === 'string' && wire[0][0].trim() ? wire[0][0] : null;
    const sdkBlob = typeof wire[0]?.[1] === 'string' && wire[0][1].trim() ? wire[0][1] : null;
    const entry: Record<string, any> | null =
      rendered || sdkBlob
        ? {
            ...(rendered ? { renderedContent: rendered } : {}),
            ...(sdkBlob ? { sdkBlob } : {}),
          }
        : null;
    const newEntry = entry && JSON.stringify(entry) !== JSON.stringify(this.entryPoint) ? entry : null;
    if (entry) this.entryPoint = entry;

    const rawSlots = Array.isArray(wire[1]) ? wire[1] : [];
    for (const raw of rawSlots.slice(0, Math.max(0, 4096 - this.slots.length))) {
      const uri = typeof raw?.[0]?.[0] === 'string' && raw[0][0].trim() ? raw[0][0] : null;
      if (!uri) {
        this.slots.push(null);
        continue;
      }
      const title = typeof raw?.[0]?.[1] === 'string' ? raw[0][1] : undefined;
      const source = { web: { uri, ...(title !== undefined ? { title } : {}) } };
      const key = JSON.stringify(source);
      const prev = this.sourceKeys.get(key);
      if (prev !== undefined) {
        this.slots.push(prev);
      } else {
        const idx = this.sources.length;
        this.sources.push(source);
        this.sourceKeys.set(key, idx);
        this.slots.push(idx);
      }
    }

    const rawSupports = Array.isArray(wire[2]) ? wire[2] : [];
    for (const raw of rawSupports.slice(0, Math.max(0, 4096 - this.supports.length))) {
      const segObj: Record<string, any> = {};
      if (typeof raw?.[0]?.[0] === 'number') segObj.partIndex = Math.floor(raw[0][0]);
      if (typeof raw?.[0]?.[1] === 'number') segObj.startIndex = Math.floor(raw[0][1]);
      if (typeof raw?.[0]?.[2] === 'number') segObj.endIndex = Math.floor(raw[0][2]);
      if (typeof raw?.[0]?.[3] === 'string') segObj.text = raw[0][3];
      const segment = Object.keys(segObj).length > 0 ? segObj : null;

      const refs: Reference[] = [];
      const seenSlots = new Set<string>();
      const rawIndices = Array.isArray(raw?.[1]) ? raw[1] : [];
      for (let i = 0; i < rawIndices.length; i++) {
        const slot = typeof rawIndices[i] === 'number' ? Math.floor(rawIndices[i]) : -1;
        if (slot < 0 || slot >= 4096) continue;
        const conf = typeof raw?.[2]?.[i] === 'number' ? raw[2][i] : null;
        const rk = `${slot}:${conf}`;
        if (seenSlots.has(rk)) continue;
        seenSlots.add(rk);
        refs.push({ slot, confidence: conf });
      }
      if (refs.length === 0) continue;
      this.supports.push({ segmentKey: JSON.stringify(segment), segment, references: refs });
    }

    const rawQueries = Array.isArray(wire[4]) ? wire[4] : [];
    for (const q of rawQueries) {
      if (this.queries.size >= 1024) break;
      if (typeof q === 'string' && q.trim()) this.queries.add(q);
    }

    const ready: Record<string, any>[] = [];
    for (const { segmentKey, segment, refs } of this.resolvedSupports()) {
      let sent = this.emitted.get(segmentKey);
      if (!sent) {
        sent = new Set<number>();
        this.emitted.set(segmentKey, sent);
      }
      const fresh = new Map<number, number | null>();
      for (const [idx, conf] of refs.entries()) {
        if (!sent.has(idx)) {
          sent.add(idx);
          fresh.set(idx, conf);
        }
      }
      const json = this.supportJson(segment, fresh);
      if (json) ready.push(json);
    }

    const allQueries = [...this.queries];
    return this.payload(newEntry, this.sources.slice(startingSource), ready, allQueries.slice(startingQuery));
  }

  json(): Record<string, any> | null {
    const supportsJson = this.resolvedSupports()
      .map(({ segment, refs }) => this.supportJson(segment, refs))
      .filter((s): s is Record<string, any> => s !== null);
    return this.payload(this.entryPoint, this.sources, supportsJson, [...this.queries]);
  }

  private resolvedSupports(): Array<{ segmentKey: string; segment: Record<string, any> | null; refs: Map<number, number | null> }> {
    const bySeg = new Map<string, { segment: Record<string, any> | null; refs: Map<number, number | null> }>();
    for (const sup of this.supports) {
      let entry = bySeg.get(sup.segmentKey);
      if (!entry) {
        entry = { segment: sup.segment, refs: new Map<number, number | null>() };
        bySeg.set(sup.segmentKey, entry);
      }
      for (const ref of sup.references) {
        const idx = this.slots[ref.slot];
        if (idx === null || idx === undefined) continue;
        if (!entry.refs.has(idx) || entry.refs.get(idx) === null) {
          entry.refs.set(idx, ref.confidence);
        }
      }
    }
    return [...bySeg.entries()].map(([segmentKey, v]) => ({ segmentKey, ...v }));
  }

  private supportJson(segment: Record<string, any> | null, refs: Map<number, number | null>): Record<string, any> | null {
    if (refs.size === 0) return null;
    const keys = [...refs.keys()];
    const scores = [...refs.values()].filter((v): v is number => v !== null);
    const out: Record<string, any> = { groundingChunkIndices: keys };
    if (segment) out.segment = segment;
    if (scores.length === keys.length) out.confidenceScores = scores;
    return out;
  }

  private payload(
    entry: Record<string, any> | null,
    sources: Record<string, any>[],
    supports: Record<string, any>[],
    queries: string[],
  ): Record<string, any> | null {
    const out: Record<string, any> = {};
    if (entry) out.searchEntryPoint = entry;
    if (sources.length > 0) out.groundingChunks = sources;
    if (supports.length > 0) out.groundingSupports = supports;
    if (queries.length > 0) out.webSearchQueries = queries;
    return Object.keys(out).length > 0 ? out : null;
  }
}

function codePointCount(str: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) i++;
    count++;
  }
  return count;
}

export function buildAnnotations(grounding: Record<string, any> | null, parts: Record<string, any>[]): Record<string, any>[] {
  if (!grounding) return [];
  const sources: any[] = Array.isArray(grounding.groundingChunks) ? grounding.groundingChunks : [];
  const supports: any[] = Array.isArray(grounding.groundingSupports) ? grounding.groundingSupports : [];
  let offset = 0;
  const visible = parts.map((part) => {
    const text = part.thought === true ? null : typeof part.text === 'string' ? part.text : null;
    if (text === null) return null;
    const entry = { text, offset };
    offset += codePointCount(text);
    return entry;
  });

  const seen = new Set<string>();
  const results: Record<string, any>[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });

  for (const support of supports) {
    const segment = support?.segment;
    const partIndex = typeof segment?.partIndex === 'number' ? segment.partIndex : 0;
    const item = visible[partIndex];
    if (!item) continue;
    const bytes = Buffer.from(item.text, 'utf8');
    const start = typeof segment?.startIndex === 'number' ? segment.startIndex : 0;
    const end = typeof segment?.endIndex === 'number' ? segment.endIndex : -1;
    if (start < 0 || start >= end || end > bytes.length) continue;
    let prefix: string;
    let cited: string;
    try {
      prefix = decoder.decode(bytes.subarray(0, start));
      cited = decoder.decode(bytes.subarray(start, end));
    } catch {
      continue;
    }
    if (typeof segment?.text === 'string' && segment.text.length > 0 && segment.text !== cited) continue;
    const lower = item.offset + codePointCount(prefix);
    const upper = lower + codePointCount(cited);
    const indices: any[] = Array.isArray(support?.groundingChunkIndices) ? support.groundingChunkIndices : [];
    for (const idx of indices) {
      const web = typeof idx === 'number' ? sources[idx]?.web : null;
      const uri = typeof web?.uri === 'string' ? web.uri : null;
      if (!uri) continue;
      const citation = {
        type: 'url_citation',
        url_citation: {
          url: uri,
          title: typeof web.title === 'string' ? web.title : '',
          start_index: lower,
          end_index: upper,
        },
      };
      const key = JSON.stringify(citation);
      if (!seen.has(key)) {
        seen.add(key);
        results.push(citation);
      }
    }
  }
  return results;
}
