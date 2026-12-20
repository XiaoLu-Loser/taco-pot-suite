import crypto from 'crypto';
import { ApiProtocol } from '../shared/types';
import { ModelSpec } from './catalog';
import { GatewayFailure } from './errors';
import { buildAnnotations, Grounding } from './grounding';
import { generateToolCallId, ThoughtSignatures } from './requestConversion';
import { chunkPromptBlocked, chunkToGeminiJson, GenerationChunk, isSafetyFinish, mergeUsage, Usage } from './wireDecoder';

export type Delivery = 'ONE' | 'SSE' | 'JSON_ARRAY';

export function deliveryLabel(d: Delivery): string {
  return d === 'ONE' ? '非流式' : d === 'SSE' ? 'SSE' : 'JSON 流';
}

export interface OutputEvent {
  body: Record<string, any>;
}

interface PendingText {
  text: string;
  thought: boolean;
  signature: string | null;
}

export class PartBuffer {
  private pending: PendingText | null = null;
  private readonly parts: Record<string, any>[] = [];
  private bytes = 0;
  overflow = false;

  constructor(
    private readonly coalesceSignedTail: boolean,
    private readonly limit = 32 * 1024 * 1024,
    private readonly partLimit = 65_536,
    private readonly visibleTextOnly = false,
  ) {}

  append(part: Record<string, any>): void {
    if (this.overflow) return;
    const rawText = typeof part.text === 'string' ? part.text : null;
    const rawSig = typeof part.thoughtSignature === 'string' ? part.thoughtSignature : null;
    const thought = part.thought === true;
    const keys = Object.keys(part);
    const textOnly = rawText !== null && keys.every((k) => k === 'text' || k === 'thought' || k === 'thoughtSignature');
    const text = this.visibleTextOnly && thought && textOnly ? '' : rawText;
    const signature = !rawSig ? null : this.visibleTextOnly ? '1' : rawSig;
    const sanitizedPart = this.visibleTextOnly && !textOnly ? (({ thoughtSignature: _, ...rest }) => rest)(part) : part;

    this.bytes += textOnly
      ? text!.length * 2 + (signature?.length ?? 0) * 2 + 32
      : JSON.stringify(sanitizedPart).length * 2 + 32;
    if (this.bytes > this.limit) {
      this.overflow = true;
      this.parts.length = 0;
      this.pending = null;
      return;
    }

    if (
      textOnly &&
      this.pending &&
      this.pending.thought === thought &&
      !this.pending.signature &&
      (this.coalesceSignedTail || !signature)
    ) {
      this.pending.text += text!;
      this.pending.signature = signature;
      return;
    }

    this.flush();
    if (this.parts.length >= this.partLimit) {
      this.overflow = true;
      this.parts.length = 0;
      return;
    }

    if (textOnly) {
      this.pending = { text: text!, thought, signature };
    } else {
      this.parts.push(sanitizedPart);
    }
  }

  result(): Record<string, any>[] {
    this.flush();
    return [...this.parts];
  }

  private flush(): void {
    if (!this.pending) return;
    const p = this.pending;
    const out: Record<string, any> = { text: p.text };
    if (p.thought) out.thought = true;
    if (p.signature && !this.visibleTextOnly) out.thoughtSignature = p.signature;
    this.parts.push(out);
    this.pending = null;
  }
}

export class ResponseConversion {
  private readonly id = 'chatcmpl-' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
  private readonly created = Math.floor(Date.now() / 1000);
  private readonly buffered: PartBuffer | null;
  private readonly citationsBuffer: PartBuffer | null;
  private readonly grounding = new Grounding();
  private feedback: Record<string, any> | null = null;
  private promptBlocked = false;
  private blockMessage: string | null = null;
  private responseId: string | null = null;
  private reason: string | null = null;
  private finishMessage: string | null = null;
  usage: Usage | null = null;
  private readonly toolProofs = new Map<string, string>();
  private toolCount = 0;
  private started = false;
  private geminiStarted = false;
  private hasText = false;

  constructor(
    private readonly protocol: ApiProtocol,
    private readonly spec: ModelSpec,
    private readonly stream: boolean,
    private readonly includeUsage: boolean,
    private readonly includeGrounding: boolean,
    capture: boolean,
    private readonly signatures: ThoughtSignatures,
  ) {
    this.buffered = !stream
      ? new PartBuffer(protocol === 'OPENAI')
      : capture
        ? new PartBuffer(protocol === 'OPENAI', 2 * 1024 * 1024, 4096)
        : null;
    this.citationsBuffer =
      stream && includeGrounding && protocol === 'OPENAI'
        ? new PartBuffer(true, 4 * 1024 * 1024, 4096, true)
        : null;
  }

  get groundingSources(): number {
    return this.grounding.sourceCount;
  }

  get blocked(): boolean {
    return this.promptBlocked || isSafetyFinish(this.reason);
  }

  private get visibleFinishMessage(): string | null {
    if (this.blocked) {
      const code = (this.promptBlocked ? this.feedback?.blockReason : null) ?? this.reason;
      return this.blockMessage ?? `内容被拦截（${code}）。`;
    }
    return this.finishMessage;
  }

  async accept(chunk: GenerationChunk, emit: (event: OutputEvent) => Promise<void> | void): Promise<void> {
    if (chunk.usage) this.usage = mergeUsage(this.usage, chunk.usage);
    if (chunk.responseId && !this.responseId) this.responseId = chunk.responseId;
    if (chunkPromptBlocked(chunk)) {
      this.promptBlocked = true;
      if (typeof chunk.feedback?.blockReasonMessage === 'string' && chunk.feedback.blockReasonMessage.trim()) {
        this.blockMessage = chunk.feedback.blockReasonMessage;
      }
    }
    if (chunk.feedback && (chunkPromptBlocked(chunk) || !this.promptBlocked)) {
      this.feedback = chunk.feedback;
    }
    if (chunk.finish) {
      if (isSafetyFinish(chunk.finish) || !isSafetyFinish(this.reason)) this.reason = chunk.finish;
      if (isSafetyFinish(chunk.finish) && chunk.finishMessage?.trim()) this.blockMessage = chunk.finishMessage;
    }
    if (!this.blocked && chunk.finishMessage) this.finishMessage = chunk.finishMessage;

    const newGrounding = chunk.grounding ? this.grounding.add(chunk.grounding) : null;
    const parts = chunk.parts.map((p) => this.preparePart(p));
    for (const part of parts) {
      this.buffered?.append(part);
      this.citationsBuffer?.append(part);
    }

    if (this.buffered?.overflow && !this.stream) {
      throw new GatewayFailure(502, '响应超过一次性返回的大小上限，请使用流式请求。');
    }
    if (!this.stream) return;

    if (this.protocol === 'GEMINI') {
      const hasContent = parts.length > 0 || chunk.finish !== null || chunkPromptBlocked(chunk) || newGrounding !== null;
      if (hasContent || (this.geminiStarted && chunk.usage !== null)) {
        const frameUsage = chunk.usage ?? (!this.geminiStarted ? this.usage : null);
        this.geminiStarted = true;
        await emit({
          body: chunkToGeminiJson({ ...chunk, parts, grounding: null, usage: frameUsage }, newGrounding),
        });
      }
    } else {
      for (const part of parts) {
        await this.emitOpenAIPart(part, emit);
      }
    }
  }

  async finish(emit: (event: OutputEvent) => Promise<void> | void): Promise<void> {
    if (!this.stream || this.protocol === 'GEMINI') return;
    await this.startOpenAI(emit);
    const citations =
      this.includeGrounding && this.citationsBuffer && !this.citationsBuffer.overflow
        ? buildAnnotations(this.grounding.json(), this.citationsBuffer.result())
        : [];
    if (citations.length > 0) {
      await emit({ body: this.openAIChunk({ annotations: citations }) });
    }
    if (!this.hasText && this.toolCount === 0 && this.visibleFinishMessage?.trim()) {
      await emit({ body: this.openAIChunk({ content: this.visibleFinishMessage }) });
    }
    await emit({ body: this.openAIChunk({}, this.openAIStop()) });
    if (this.includeUsage && this.usage) {
      await emit({
        body: {
          ...this.openAIFields('chat.completion.chunk'),
          choices: [],
          usage: this.openAIUsage(this.usage),
        },
      });
    }
  }

  commitSignatures(): void {
    for (const [id, sig] of this.toolProofs.entries()) {
      this.signatures.put(this.spec.model.name, id, sig);
    }
  }

  mergedGemini(): Record<string, any> | null {
    if (this.buffered?.overflow || (this.stream && !this.buffered)) return null;
    const chunk: GenerationChunk = {
      parts: this.buffered?.result() ?? [],
      finish: this.reason,
      finishMessage: isSafetyFinish(this.reason) ? this.blockMessage : this.finishMessage,
      feedback: this.feedback,
      usage: this.usage,
      responseId: this.responseId,
      grounding: null,
      checkpoint: null,
    };
    return chunkToGeminiJson(chunk, this.grounding.json());
  }

  clientResponse(): Record<string, any> | null {
    if (!this.buffered || this.buffered.overflow) return null;
    const parts = this.buffered.result();
    if (this.protocol === 'GEMINI') return this.mergedGemini();

    const content = parts
      .map((p) => (p.thought === true ? null : this.visibleText(p)))
      .filter((s): s is string => s !== null)
      .join('');
    const reasoning = parts
      .map((p) => (p.thought === true && typeof p.text === 'string' ? p.text : null))
      .filter((s): s is string => s !== null)
      .join('');
    const tools = parts.filter((p) => p.functionCall && typeof p.functionCall === 'object').map((p) => this.openAITool(p, null));
    const citations = this.includeGrounding ? buildAnnotations(this.grounding.json(), parts) : [];
    const text = !content.trim() && tools.length === 0 ? (this.visibleFinishMessage ?? '') : content;

    const message: Record<string, any> = { role: 'assistant', content: text };
    if (reasoning.length > 0) message.reasoning_content = reasoning;
    if (tools.length > 0) message.tool_calls = tools;
    if (citations.length > 0) message.annotations = citations;

    return {
      ...this.openAIFields('chat.completion'),
      choices: [{ index: 0, message, finish_reason: this.openAIStop() }],
      usage: this.openAIUsage(this.usage),
    };
  }

  private preparePart(part: Record<string, any>): Record<string, any> {
    const call = part.functionCall;
    if (!call || typeof call !== 'object') return part;
    const prevId = typeof call.id === 'string' && call.id.trim() ? call.id : null;
    const id = prevId ?? generateToolCallId();
    if (typeof part.thoughtSignature === 'string' && part.thoughtSignature.trim() && this.toolProofs.size < 256) {
      this.toolProofs.set(id, part.thoughtSignature);
    }
    if (!this.stream || this.protocol === 'GEMINI') this.toolCount++;
    if (prevId !== null || this.protocol === 'GEMINI') return part;
    return { ...part, functionCall: { ...call, id } };
  }

  private openAIFields(type: string) {
    return { id: this.id, object: type, created: this.created, model: this.spec.requestId };
  }

  private openAIChunk(delta: Record<string, any>, finish: string | null = null) {
    return {
      ...this.openAIFields('chat.completion.chunk'),
      choices: [{ index: 0, delta, finish_reason: finish }],
    };
  }

  private openAITool(part: Record<string, any>, index: number | null) {
    const fc = part.functionCall;
    const obj: Record<string, any> = {
      id: fc.id,
      type: 'function',
      function: {
        name: fc.name,
        arguments: fc.args ? JSON.stringify(fc.args) : '{}',
      },
    };
    if (index !== null) obj.index = index;
    return obj;
  }

  private async startOpenAI(emit: (event: OutputEvent) => Promise<void> | void): Promise<void> {
    if (!this.started) {
      this.started = true;
      await emit({ body: this.openAIChunk({ role: 'assistant', content: '' }) });
    }
  }

  private async emitOpenAIPart(part: Record<string, any>, emit: (event: OutputEvent) => Promise<void> | void): Promise<void> {
    let delta: Record<string, any> | null = null;
    if (part.functionCall && typeof part.functionCall === 'object') {
      delta = { tool_calls: [this.openAITool(part, this.toolCount++)] };
    } else if (part.thought === true) {
      if (typeof part.text === 'string' && part.text.length > 0) {
        delta = { reasoning_content: part.text };
      }
    } else {
      const text = this.visibleText(part);
      if (text && text.length > 0) {
        this.hasText = true;
        delta = { content: text };
      }
    }
    if (delta) {
      await this.startOpenAI(emit);
      await emit({ body: this.openAIChunk(delta) });
    }
  }

  private visibleText(part: Record<string, any>): string | null {
    if (typeof part.text === 'string') return part.text;
    if (typeof part.executableCode?.code === 'string') return `\n\`\`\`python\n${part.executableCode.code}\n\`\`\`\n`;
    if (typeof part.codeExecutionResult?.output === 'string') return `\n\`\`\`\n${part.codeExecutionResult.output}\n\`\`\`\n`;
    if (typeof part.inlineData?.data === 'string') {
      return `![image](data:${part.inlineData.mimeType || ''};base64,${part.inlineData.data})`;
    }
    if (typeof part.fileData?.fileUri === 'string') return part.fileData.fileUri;
    return null;
  }

  private openAIStop(): string {
    if (this.blocked) return 'content_filter';
    if (this.reason === 'MAX_TOKENS') return 'length';
    if (this.toolCount > 0) return 'tool_calls';
    return 'stop';
  }

  private openAIUsage(usage: Usage | null): Record<string, any> {
    const u = usage ?? { input: 0, output: 0, cached: 0, thoughts: 0, tools: 0, total: 0 };
    const out: Record<string, any> = {
      prompt_tokens: u.input + u.tools,
      completion_tokens: u.output + u.thoughts,
      total_tokens: u.total,
      completion_tokens_details: { reasoning_tokens: u.thoughts },
    };
    if (u.cached > 0) {
      out.prompt_tokens_details = { cached_tokens: u.cached };
    }
    return out;
  }
}
