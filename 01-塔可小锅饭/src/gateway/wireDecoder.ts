import { GatewayFailure } from './errors';

export interface Usage {
  input: number;
  output: number;
  cached: number;
  thoughts: number;
  tools: number;
  total: number;
}

export function mergeUsage(a: Usage | null, b: Usage): Usage {
  if (!a) return b;
  return {
    input: Math.max(a.input, b.input),
    output: Math.max(a.output, b.output),
    cached: Math.max(a.cached, b.cached),
    thoughts: Math.max(a.thoughts, b.thoughts),
    tools: Math.max(a.tools, b.tools),
    total: Math.max(a.total, b.total),
  };
}

export function appendRoundUsage(prev: Usage, round: Usage): Usage {
  return {
    ...prev,
    output: prev.output + round.output,
    thoughts: prev.thoughts + round.thoughts,
    tools: prev.tools + round.tools,
    total: prev.total + round.output + round.thoughts + round.tools,
  };
}

export function usageToGeminiJson(u: Usage): Record<string, number> {
  const out: Record<string, number> = {
    promptTokenCount: u.input,
    candidatesTokenCount: u.output,
    totalTokenCount: u.total,
  };
  if (u.cached > 0) out.cachedContentTokenCount = u.cached;
  if (u.thoughts > 0) out.thoughtsTokenCount = u.thoughts;
  if (u.tools > 0) out.toolUsePromptTokenCount = u.tools;
  return out;
}

export function decodeUsage(raw: any): Usage | null {
  if (!Array.isArray(raw)) return null;
  const indices = [0, 1, 2, 3, 7, 9];
  if (!indices.some((i) => typeof raw[i] === 'number')) return null;
  const at = (i: number) => (typeof raw[i] === 'number' && raw[i] >= 0 ? Math.floor(raw[i]) : 0);
  const input = at(0);
  const output = at(1);
  const tools = at(7);
  const thoughts = at(9);
  const totalRaw = at(2);
  const total = totalRaw > 0 ? totalRaw : input + output + thoughts + tools;
  return { input, output, cached: at(3), thoughts, tools, total };
}

export interface GenerationChunk {
  parts: Record<string, any>[];
  finish: string | null;
  finishMessage: string | null;
  feedback: Record<string, any> | null;
  usage: Usage | null;
  responseId: string | null;
  grounding: any[] | null;
  checkpoint: string | null;
}

export function chunkPromptBlocked(c: GenerationChunk): boolean {
  const reason = c.feedback?.blockReason;
  return typeof reason === 'string' && reason !== 'BLOCK_REASON_UNSPECIFIED';
}

export function chunkHasOutput(c: GenerationChunk): boolean {
  return c.parts.length > 0 || c.finish !== null || chunkPromptBlocked(c);
}

export function chunkToGeminiJson(c: GenerationChunk, groundingJson: Record<string, any> | null = null): Record<string, any> {
  const out: Record<string, any> = {};
  if (c.parts.length > 0 || c.finish !== null || groundingJson !== null) {
    const candidate: Record<string, any> = { index: 0 };
    if (c.parts.length > 0) {
      candidate.content = { role: 'model', parts: c.parts };
    }
    if (c.finish !== null) candidate.finishReason = c.finish;
    if (c.finishMessage !== null) candidate.finishMessage = c.finishMessage;
    if (groundingJson !== null) candidate.groundingMetadata = groundingJson;
    out.candidates = [candidate];
  }
  if (c.feedback !== null) out.promptFeedback = c.feedback;
  if (c.usage !== null) out.usageMetadata = usageToGeminiJson(c.usage);
  if (c.responseId !== null) out.responseId = c.responseId;
  return out;
}

const SAFETY_FINISH_REASONS = new Set([
  'SAFETY', 'RECITATION', 'LANGUAGE', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII',
  'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION', 'ESCALATION', 'MODEL_ARMOR',
]);

export function isSafetyFinish(reason: string | null): boolean {
  return reason !== null && SAFETY_FINISH_REASONS.has(reason);
}

const BLOCK_REASONS = [
  'BLOCK_REASON_UNSPECIFIED', 'SAFETY', 'OTHER', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'IMAGE_SAFETY',
];

const FINISH_REASONS: Record<number, string> = {
  1: 'STOP', 2: 'MAX_TOKENS', 3: 'SAFETY', 4: 'RECITATION', 5: 'LANGUAGE',
  6: 'OTHER', 7: 'BLOCKLIST', 8: 'PROHIBITED_CONTENT', 9: 'SPII', 10: 'MALFORMED_FUNCTION_CALL',
  11: 'IMAGE_SAFETY', 12: 'UNEXPECTED_TOOL_CALL', 13: 'TOO_MANY_TOOL_CALLS', 14: 'IMAGE_PROHIBITED_CONTENT',
  15: 'NO_IMAGE', 16: 'IMAGE_RECITATION', 17: 'IMAGE_OTHER', 22: 'CONTINUATION',
};

function decodeScalar(data: any): any {
  if (!Array.isArray(data)) return data ?? null;
  if (typeof data[3] === 'boolean') return data[3];
  if (data[3] === 0 || data[3] === 1) return data[3] === 1;
  if (data[1] !== null && data[1] !== undefined) return data[1];
  if (typeof data[2] === 'string') return data[2];
  if (data[4] !== null && data[4] !== undefined) return decodeStruct(data[4]);
  if (Array.isArray(data[5])) {
    const list = Array.isArray(data[5][0]) ? data[5][0] : [];
    return list.map(decodeScalar);
  }
  return null;
}

function decodeStruct(data: any): Record<string, any> {
  if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  const out: Record<string, any> = {};
  const entries = Array.isArray(data?.[0]) ? data[0] : [];
  for (const entry of entries) {
    if (typeof entry?.[0] === 'string') {
      out[entry[0]] = decodeScalar(entry[1]);
    }
  }
  return out;
}

function decodePart(part: any): Record<string, any> | null {
  if (!Array.isArray(part) || part.length === 0) return null;
  if (part.length === 2 && Array.isArray(part[0]) && typeof part[1] === 'string') return null;

  const thought = part[12] === 1 || part[12] === true || part[0] === 1 || part[0] === true;
  const signature = typeof part[14] === 'string' && part[14].length > 0 ? part[14] : null;

  const wrap = (key: string, detail: Record<string, any>) => {
    const obj: Record<string, any> = { [key]: detail };
    if (signature) obj.thoughtSignature = signature;
    if (thought) obj.thought = true;
    return obj;
  };

  if (Array.isArray(part[2]) && part[2].length >= 2) {
    return wrap('inlineData', {
      mimeType: typeof part[2][0] === 'string' ? part[2][0] : '',
      data: typeof part[2][1] === 'string' ? part[2][1] : '',
    });
  }

  const call = Array.isArray(part[10]) ? part[10] : Array.isArray(part[3]) ? part[3] : null;
  if (call && typeof call[0] === 'string' && call[0].length > 0) {
    const fc: Record<string, any> = { name: call[0], args: decodeStruct(call[1]) };
    if (typeof call[2] === 'string') fc.id = call[2];
    return wrap('functionCall', fc);
  }

  const resp = Array.isArray(part[11]) ? part[11] : Array.isArray(part[4]) ? part[4] : null;
  if (resp && typeof resp[0] === 'string') {
    const inlineParts = Array.isArray(resp[7])
      ? resp[7]
          .map((item: any) =>
            typeof item?.[0]?.[0] === 'string'
              ? { inlineData: { mimeType: item[0][0], data: typeof item[0][1] === 'string' ? item[0][1] : '' } }
              : null,
          )
          .filter(Boolean)
      : [];
    const fr: Record<string, any> = { name: resp[0], response: decodeStruct(resp[1]) };
    if (typeof resp[2] === 'string') fr.id = resp[2];
    if (inlineParts.length > 0) fr.parts = inlineParts;
    return wrap('functionResponse', fr);
  }

  if (typeof part[5]?.[1] === 'string') {
    return wrap('fileData', {
      mimeType: typeof part[5][0] === 'string' ? part[5][0] : '',
      fileUri: part[5][1],
    });
  }

  if (typeof part[8]?.[1] === 'string') {
    return wrap('executableCode', {
      language: part[8][0] === 1 ? 'PYTHON' : 'LANGUAGE_UNSPECIFIED',
      code: part[8][1],
    });
  }

  if (typeof part[9]?.[1] === 'string') {
    const outcome = part[9][0] === 2 ? 'OUTCOME_FAILED' : part[9][0] === 3 ? 'OUTCOME_DEADLINE_EXCEEDED' : 'OUTCOME_OK';
    return wrap('codeExecutionResult', { outcome, output: part[9][1] });
  }

  const text = typeof part[1] === 'string' ? part[1] : '';
  if (!text && !signature && !thought) return null;
  const obj: Record<string, any> = { text };
  if (thought) obj.thought = true;
  if (signature) obj.thoughtSignature = signature;
  return obj;
}

export class WireDecoder {
  private generation: number | null = null;
  private sawTerminal = false;
  private chunks = 0;

  decodeFrame(frame: any[]): GenerationChunk | null {
    const generationId = Array.isArray(frame[4]) ? (typeof frame[4][1] === 'number' ? frame[4][1] : 0) : null;
    const candidate = frame[0]?.[0];
    const rawParts = Array.isArray(candidate?.[0]?.[0]) ? candidate[0][0] : [];
    const parts = rawParts.map(decodePart).filter((p: any): p is Record<string, any> => p !== null);
    const reasonCode = typeof candidate?.[1] === 'number' && candidate[1] > 0 ? candidate[1] : null;
    const reason = reasonCode !== null ? (FINISH_REASONS[reasonCode] ?? `UNKNOWN_FINISH_REASON_${reasonCode}`) : null;
    const blockCode = typeof frame[1]?.[0] === 'number' && frame[1][0] >= 0 ? frame[1][0] : null;
    const feedback =
      blockCode !== null
        ? {
            blockReason: BLOCK_REASONS[blockCode] ?? `UNKNOWN_BLOCK_REASON_${blockCode}`,
            ...(typeof frame[1]?.[2] === 'string' && frame[1][2] ? { blockReasonMessage: frame[1][2] } : {}),
          }
        : null;

    if (generationId !== null && this.generation !== null && generationId !== this.generation) return null;

    const chunk: GenerationChunk = {
      parts,
      finish: reason,
      finishMessage: typeof candidate?.[3] === 'string' && candidate[3] ? candidate[3] : null,
      feedback,
      usage: decodeUsage(frame[2]),
      responseId: typeof frame[7] === 'string' && frame[7] ? frame[7] : null,
      grounding: Array.isArray(candidate?.[7]) ? candidate[7] : null,
      checkpoint: typeof candidate?.[8] === 'string' && candidate[8] ? candidate[8] : null,
    };

    if (generationId !== null && this.generation === null) {
      if (!chunkHasOutput(chunk)) return null;
      this.generation = generationId;
    }

    if (
      chunkHasOutput(chunk) ||
      chunk.usage !== null ||
      feedback !== null ||
      chunk.grounding !== null ||
      chunk.checkpoint !== null ||
      chunk.responseId !== null
    ) {
      return chunk;
    }
    return null;
  }

  /**
   * Incrementally consumes UTF-8 / Buffer chunks from an async iterable upstream response.
   */
  async consume(
    source: AsyncIterable<Uint8Array>,
    emit: (chunk: GenerationChunk) => Promise<void> | void,
    onRawText?: (text: string) => void,
  ): Promise<void> {
    const decoder = new TextDecoder('utf-8');
    let state:
      | 'INIT'
      | 'PREFIX_1'
      | 'PREFIX_2'
      | 'PREFIX_3'
      | 'OUTER_OPEN'
      | 'EXPECT_BATCH_OR_END'
      | 'EXPECT_FRAME_OR_END'
      | 'IN_FRAME'
      | 'AFTER_FRAME'
      | 'AFTER_BATCH'
      | 'DONE' = 'INIT';

    let frameBuf = '';
    let depth = 0;
    let quoted = false;
    let escaped = false;

    const isWs = (ch: string) => ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';

    const processText = async (text: string) => {
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];

        if (state === 'IN_FRAME') {
          frameBuf += ch;
          if (frameBuf.length >= 16 * 1024 * 1024 || depth > 256) {
            throw new GatewayFailure(502, '上游响应分片不完整或超出处理上限。');
          }
          if (escaped) {
            escaped = false;
          } else if (quoted && ch === '\\') {
            escaped = true;
          } else if (ch === '"') {
            quoted = !quoted;
          } else if (!quoted && (ch === '[' || ch === '{')) {
            depth++;
          } else if (!quoted && (ch === ']' || ch === '}')) {
            depth--;
            if (depth === 0) {
              let parsed: any;
              try {
                parsed = JSON.parse(frameBuf);
              } catch {
                throw new GatewayFailure(502, '上游返回了无法解析的响应分片。');
              }
              if (!Array.isArray(parsed)) {
                throw new GatewayFailure(502, '上游返回了无法解析的响应分片。');
              }
              const decoded = this.decodeFrame(parsed);
              if (decoded) {
                if (decoded.finish !== null || chunkPromptBlocked(decoded)) {
                  this.sawTerminal = true;
                }
                await emit(decoded);
              }
              this.chunks++;
              frameBuf = '';
              state = 'AFTER_FRAME';
            }
          }
          continue;
        }

        if (state === 'PREFIX_1') {
          if (ch !== ']') throw new GatewayFailure(502, '上游返回了无效的 MakerSuite 数据流。');
          state = 'PREFIX_2';
          continue;
        }
        if (state === 'PREFIX_2') {
          if (ch !== '}') throw new GatewayFailure(502, '上游返回了无效的 MakerSuite 数据流。');
          state = 'PREFIX_3';
          continue;
        }
        if (state === 'PREFIX_3') {
          if (ch !== "'") throw new GatewayFailure(502, '上游返回了无效的 MakerSuite 数据流。');
          state = 'OUTER_OPEN';
          continue;
        }

        if (isWs(ch)) continue;

        if (state === 'INIT') {
          if (ch === ')') {
            state = 'PREFIX_1';
          } else if (ch === '[') {
            state = 'EXPECT_BATCH_OR_END';
          } else {
            throw new GatewayFailure(502, '上游返回了无效的 MakerSuite 数据流。');
          }
        } else if (state === 'OUTER_OPEN') {
          if (ch === '[') {
            state = 'EXPECT_BATCH_OR_END';
          } else {
            throw new GatewayFailure(502, '上游返回了无效的 MakerSuite 数据流。');
          }
        } else if (state === 'EXPECT_BATCH_OR_END') {
          if (ch === ']') {
            state = 'DONE';
          } else if (ch === '[') {
            state = 'EXPECT_FRAME_OR_END';
          } else {
            throw new GatewayFailure(502, '上游返回了无效的 MakerSuite 数据流。');
          }
        } else if (state === 'EXPECT_FRAME_OR_END') {
          if (ch === ']') {
            state = 'AFTER_BATCH';
          } else if (ch === '[') {
            frameBuf = '[';
            depth = 1;
            quoted = false;
            escaped = false;
            state = 'IN_FRAME';
          } else {
            throw new GatewayFailure(502, '上游返回了无效的 MakerSuite 数据流。');
          }
        } else if (state === 'AFTER_FRAME') {
          if (ch === ']') {
            state = 'AFTER_BATCH';
          } else if (ch === ',') {
            state = 'EXPECT_FRAME_OR_END';
          } else {
            throw new GatewayFailure(502, '上游返回了无效的 MakerSuite 数据流。');
          }
        } else if (state === 'AFTER_BATCH') {
          if (ch === ']') {
            state = 'DONE';
          } else if (ch === ',') {
            state = 'EXPECT_BATCH_OR_END';
          } else {
            throw new GatewayFailure(502, '上游返回了无效的 MakerSuite 数据流。');
          }
        } else if (state === 'DONE') {
          throw new GatewayFailure(502, '上游在返回完整生成结果前结束了响应。');
        }
      }
    };

    for await (const bytes of source) {
      const text = decoder.decode(bytes, { stream: true });
      if (text) {
        onRawText?.(text);
        await processText(text);
      }
    }
    const tail = decoder.decode();
    if (tail) {
      onRawText?.(tail);
      await processText(tail);
    }

    if ((state as string) !== 'DONE' || this.chunks === 0 || !this.sawTerminal) {
      throw new GatewayFailure(502, '上游在返回完整生成结果前结束了响应。');
    }
  }
}
