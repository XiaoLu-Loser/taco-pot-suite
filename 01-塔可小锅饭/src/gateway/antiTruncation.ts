/**
 * 模块职责：全模型流式抗截断（Anti-Truncation）核心算法模块，负责结束哨兵 [[END]] 的协议注入、
 *          流式哨兵缓冲过滤（SentinelStreamFilter）、多轮续写首尾重叠去重（OverlapDeduper）、
 *          Gemini / OpenAI 续写请求体构造以及截断续写判定条件（shouldContinueGeneration）。
 * 核心导出：ANTI_TRUNC_SENTINEL, ANTI_TRUNC_SYSTEM_RULE, shouldUseSentinelForGemini,
 *          shouldUseSentinelForOpenAI, injectSentinelIntoGeminiBody, injectSentinelIntoOpenAIBody,
 *          SentinelStreamFilter, OverlapDeduper, buildContinuationUserPrompt,
 *          buildGeminiContinuationBody, buildOpenAIContinuationBody, shouldContinueGeneration
 */

export const ANTI_TRUNC_SENTINEL = '[[END]]';

export const ANTI_TRUNC_SYSTEM_RULE = [
  '[Output Completion Protocol]',
  `When and ONLY when your entire response is completely finished, append the exact token ${ANTI_TRUNC_SENTINEL} at the very end of your output.`,
  `Never mention, explain, quote, or include ${ANTI_TRUNC_SENTINEL} anywhere else.`,
].join('\n');

const HARD_STOP_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'LANGUAGE',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'CONTENT_FILTER',
  'TOOL_CALLS',
  'FUNCTION_CALL',
  'IMAGE_SAFETY',
  'IMAGE_PROHIBITED_CONTENT',
  'IMAGE_RECITATION',
  'ESCALATION',
  'MODEL_ARMOR',
]);

function isPlainObject(v: unknown): v is Record<string, any> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function shouldUseSentinelForGemini(geminiBody: Record<string, any>): boolean {
  if (Array.isArray(geminiBody.tools)) {
    for (const tool of geminiBody.tools) {
      const decls = Array.isArray(tool?.functionDeclarations)
        ? tool.functionDeclarations
        : Array.isArray(tool?.function_declarations)
          ? tool.function_declarations
          : null;
      if (decls && decls.length > 0) return false;
    }
  }
  const gc = geminiBody.generationConfig;
  if (isPlainObject(gc)) {
    const mime = typeof gc.responseMimeType === 'string' ? gc.responseMimeType.trim().toLowerCase() : '';
    if (mime === 'application/json') return false;
    if (gc.responseSchema != null || gc.responseJsonSchema != null) return false;
  }
  return true;
}

export function shouldUseSentinelForOpenAI(requestJson: Record<string, any>): boolean {
  if (Array.isArray(requestJson.tools) && requestJson.tools.length > 0) return false;
  if (Array.isArray(requestJson.functions) && requestJson.functions.length > 0) return false;
  const rf = requestJson.response_format;
  if (isPlainObject(rf)) {
    const rfType = typeof rf.type === 'string' ? rf.type.trim().toLowerCase() : '';
    if (rfType === 'json_object' || rfType === 'json_schema') return false;
  }
  return true;
}

export function injectSentinelIntoGeminiBody(geminiBody: Record<string, any>): Record<string, any> {
  const existing = geminiBody.systemInstruction;
  let nextSystem: Record<string, any>;

  if (isPlainObject(existing) && Array.isArray(existing.parts)) {
    const alreadyHas = existing.parts.some(
      (p: any) => typeof p?.text === 'string' && p.text.includes(ANTI_TRUNC_SENTINEL),
    );
    const clonedParts = existing.parts.map((p: any) => (isPlainObject(p) ? { ...p } : p));
    if (!alreadyHas) {
      clonedParts.push({ text: ANTI_TRUNC_SYSTEM_RULE });
    }
    nextSystem = { ...existing, parts: clonedParts };
  } else if (typeof existing === 'string' && existing.trim()) {
    const parts: Record<string, any>[] = [{ text: existing }];
    if (!existing.includes(ANTI_TRUNC_SENTINEL)) {
      parts.push({ text: ANTI_TRUNC_SYSTEM_RULE });
    }
    nextSystem = { role: 'user', parts };
  } else {
    nextSystem = { role: 'user', parts: [{ text: ANTI_TRUNC_SYSTEM_RULE }] };
  }

  return {
    ...geminiBody,
    systemInstruction: nextSystem,
  };
}

export function injectSentinelIntoOpenAIBody(requestJson: Record<string, any>): Record<string, any> {
  const rawMessages = Array.isArray(requestJson.messages) ? requestJson.messages : [];
  const messages = rawMessages.map((m: any) => {
    if (!isPlainObject(m)) return m;
    return Array.isArray(m.content) ? { ...m, content: [...m.content] } : { ...m };
  });

  const sysIdx = messages.findIndex((m: any) => {
    const role = typeof m?.role === 'string' ? m.role.trim().toLowerCase() : '';
    return role === 'system' || role === 'developer';
  });

  if (sysIdx >= 0) {
    const sysMsg = messages[sysIdx];
    if (typeof sysMsg.content === 'string') {
      if (!sysMsg.content.includes(ANTI_TRUNC_SENTINEL)) {
        sysMsg.content = sysMsg.content.trim()
          ? `${sysMsg.content}\n\n${ANTI_TRUNC_SYSTEM_RULE}`
          : ANTI_TRUNC_SYSTEM_RULE;
      }
    } else if (Array.isArray(sysMsg.content)) {
      const alreadyHas = sysMsg.content.some(
        (b: any) => typeof b?.text === 'string' && b.text.includes(ANTI_TRUNC_SENTINEL),
      );
      if (!alreadyHas) {
        sysMsg.content.push({ type: 'text', text: `\n\n${ANTI_TRUNC_SYSTEM_RULE}` });
      }
    } else {
      sysMsg.content = ANTI_TRUNC_SYSTEM_RULE;
    }
  } else {
    messages.unshift({ role: 'system', content: ANTI_TRUNC_SYSTEM_RULE });
  }

  return {
    ...requestJson,
    messages,
  };
}

export class SentinelStreamFilter {
  private buf = '';
  public sentinelFound = false;

  constructor(private readonly sentinel = ANTI_TRUNC_SENTINEL) {}

  push(text: string): string {
    if (!text || this.sentinelFound) return '';
    this.buf += text;

    const idx = this.buf.indexOf(this.sentinel);
    if (idx >= 0) {
      this.sentinelFound = true;
      const before = this.buf.slice(0, idx).replace(/[ \t\r\n]+$/, '');
      this.buf = '';
      return before;
    }

    let hold = this.sentinel.length;
    // If buffer ends with a partial prefix of the sentinel, also hold up to 4 preceding whitespace chars
    // so newlines/spaces right before a split sentinel never leak into the stream.
    for (let k = this.sentinel.length - 1; k >= 1; k--) {
      if (this.buf.endsWith(this.sentinel.slice(0, k))) {
        let ws = 0;
        while (ws < 4 && this.buf.length - k - ws - 1 >= 0) {
          const ch = this.buf[this.buf.length - k - ws - 1];
          if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') ws++;
          else break;
        }
        hold = Math.max(hold, k + ws);
        break;
      }
    }
    if (this.buf.length <= hold) return '';

    const emitLen = this.buf.length - hold;
    const out = this.buf.slice(0, emitLen);
    this.buf = this.buf.slice(emitLen);
    return out;
  }

  flush(): string {
    const remaining = this.buf;
    this.buf = '';
    if (!remaining) return '';
    const idx = remaining.indexOf(this.sentinel);
    if (idx >= 0) {
      this.sentinelFound = true;
      return remaining.slice(0, idx).replace(/[ \t\r\n]+$/, '');
    }
    return remaining;
  }
}

function findLongestSuffixPrefixOverlap(tail: string, head: string, minLen: number): number {
  const maxLen = Math.min(tail.length, head.length);
  for (let len = maxLen; len >= minLen; len--) {
    if (tail.endsWith(head.slice(0, len))) {
      return len;
    }
  }
  return 0;
}

export class OverlapDeduper {
  private readonly tail: string;
  private readonly tailTrimEnd: string;
  private buf = '';
  private resolved = false;

  constructor(
    previousAccumulatedText: string,
    private readonly bufferLimit = 160,
    tailWindow = 240,
  ) {
    this.tail = previousAccumulatedText.slice(-tailWindow);
    this.tailTrimEnd = this.tail.replace(/[ \t\r\n]+$/, '');
  }

  push(text: string): string {
    if (!text) return '';
    if (this.resolved) return text;
    this.buf += text;
    if (this.buf.length >= this.bufferLimit) {
      return this.resolveBuffer();
    }
    // Low-latency fast path when we already have enough leading characters that cannot overlap tail
    const core = this.buf.replace(/^[ \t\r\n]*(?:(?:\.\.\.|…)[ \t\r\n]*)?/, '');
    if (core.length >= 8 && !this.tail.includes(core.slice(0, 4))) {
      return this.resolveBuffer();
    }
    return '';
  }

  flush(): string {
    if (this.resolved) return '';
    return this.resolveBuffer();
  }

  private resolveBuffer(): string {
    this.resolved = true;
    const head = this.buf;
    this.buf = '';
    if (!head || !this.tail) return head;

    // 1. Exact suffix-prefix overlap against raw tail (min length 4)
    const exactOverlap = findLongestSuffixPrefixOverlap(this.tail, head, 4);
    if (exactOverlap >= 4) {
      return head.slice(exactOverlap);
    }

    // 2. Leading whitespace / ellipsis before suffix-prefix overlap
    const leadMatch = head.match(/^([ \t\r\n]*(?:(?:\.\.\.|…)[ \t\r\n]*)?)/);
    const leadLen = leadMatch ? leadMatch[1].length : 0;
    const headCore = head.slice(leadLen);
    if (headCore.length >= 4) {
      const coreOverlapRaw = findLongestSuffixPrefixOverlap(this.tail, headCore, 4);
      const coreOverlapTrim = findLongestSuffixPrefixOverlap(this.tailTrimEnd, headCore, 4);
      const bestCore = Math.max(coreOverlapRaw, coreOverlapTrim);
      if (bestCore >= 4) {
        return headCore.slice(bestCore);
      }

      // 3. Model echoed the last line / anchor sentence from tailTrimEnd
      const lastLine = this.tailTrimEnd.split(/\r?\n/).pop()?.trim() ?? '';
      if (lastLine.length >= 6) {
        if (headCore.startsWith(lastLine)) {
          return headCore.slice(lastLine.length);
        }
        const lastLineNoPunct = lastLine.replace(/[，。、；：！？,.;:!?…]+$/, '');
        if (lastLineNoPunct.length >= 8 && headCore.startsWith(lastLineNoPunct)) {
          return headCore.slice(lastLineNoPunct.length);
        }
      }

      // 4. Tail without single trailing punctuation echoed
      const tailNoPunct = this.tailTrimEnd.replace(/[，。、；：！？,.;:!?…]$/, '');
      if (tailNoPunct !== this.tailTrimEnd) {
        const punctOverlap = findLongestSuffixPrefixOverlap(tailNoPunct, headCore, 8);
        if (punctOverlap >= 8) {
          return headCore.slice(punctOverlap);
        }
      }
    }

    // 5. Exact whitespace / punctuation seam echo
    if (this.tail.endsWith('\n\n') && head.startsWith('\n')) {
      return head.replace(/^\n+/, '');
    }
    const lastChar = this.tail[this.tail.length - 1];
    if (lastChar && '，。；：！？,;:!?'.includes(lastChar) && head.startsWith(lastChar)) {
      return head.slice(1);
    }

    return head;
  }
}

export function buildContinuationUserPrompt(accumulatedText: string, useSentinel: boolean): string {
  const trimmed = accumulatedText.replace(/[ \t\r\n]+$/, '');
  const anchor = trimmed.slice(-100);
  const lines = [
    'Your previous output was cut off before finishing. Continue seamlessly from immediately after this exact ending:',
    `"""${anchor}"""`,
    'Rules:',
    '1. Continue from the exact next character with ZERO repetition of already-written text.',
    '2. Do NOT add greetings, apologies, transition phrases, or meta-commentary.',
  ];
  if (useSentinel) {
    lines.push(
      `3. When and ONLY when your entire response is completely finished, append ${ANTI_TRUNC_SENTINEL} at the very end.`,
    );
  }
  return lines.join('\n');
}

export function buildGeminiContinuationBody(
  originalBody: Record<string, any>,
  accumulatedText: string,
  useSentinel: boolean,
): Record<string, any> {
  const base = useSentinel ? injectSentinelIntoGeminiBody(originalBody) : { ...originalBody };
  const rawContents = Array.isArray(base.contents) ? base.contents : [];
  const clonedContents = rawContents.map((c: any) => {
    if (!isPlainObject(c)) return c;
    return {
      ...c,
      parts: Array.isArray(c.parts) ? c.parts.map((p: any) => (isPlainObject(p) ? { ...p } : p)) : c.parts,
    };
  });

  // Always append model turn + user continuation prompt so request NEVER ends with a model turn
  clonedContents.push(
    { role: 'model', parts: [{ text: accumulatedText }] },
    { role: 'user', parts: [{ text: buildContinuationUserPrompt(accumulatedText, useSentinel) }] },
  );

  return {
    ...base,
    contents: clonedContents,
  };
}

export function buildOpenAIContinuationBody(
  originalBody: Record<string, any>,
  accumulatedText: string,
  useSentinel: boolean,
): Record<string, any> {
  const base = useSentinel ? injectSentinelIntoOpenAIBody(originalBody) : { ...originalBody };
  const rawMessages = Array.isArray(base.messages) ? base.messages : [];
  const clonedMessages = rawMessages.map((m: any) => {
    if (!isPlainObject(m)) return m;
    return Array.isArray(m.content) ? { ...m, content: [...m.content] } : { ...m };
  });

  clonedMessages.push(
    { role: 'assistant', content: accumulatedText },
    { role: 'user', content: buildContinuationUserPrompt(accumulatedText, useSentinel) },
  );

  return {
    ...base,
    messages: clonedMessages,
  };
}

export function shouldContinueGeneration(params: {
  round: number;
  maxRounds: number;
  useSentinel: boolean;
  sentinelFound: boolean;
  finishReason: string | null;
  hadToolCalls: boolean;
  blocked: boolean;
  roundVisibleText: string;
  totalVisibleText: string;
  streamErrored: boolean;
}): boolean {
  if (params.round >= params.maxRounds) return false;
  if (params.hadToolCalls || params.blocked) return false;
  if (params.sentinelFound) return false;
  if (params.totalVisibleText.trim().length === 0) return false;
  if (params.round > 1 && params.roundVisibleText.trim().length === 0) return false;
  if (params.streamErrored) return true;

  const fr = (params.finishReason || '').trim().toUpperCase();
  if (HARD_STOP_FINISH_REASONS.has(fr)) return false;
  if (fr === 'MAX_TOKENS' || fr === 'LENGTH' || fr === 'OTHER' || fr === '') {
    return true;
  }
  if (params.useSentinel && !params.sentinelFound) {
    return true;
  }
  return false;
}
