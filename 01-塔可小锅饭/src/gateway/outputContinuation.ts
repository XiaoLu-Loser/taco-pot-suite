import { CatalogModel } from '../shared/types';
import { GatewayFailure } from './errors';
import { appendRoundUsage, GenerationChunk, mergeUsage, Usage } from './wireDecoder';
import { setSlot, WireEncoder } from './wireEncoder';

const ROUND_SIZE = 32_768;

export class OutputContinuation {
  readonly totalLimit: number;
  private readonly seenCheckpoints = new Map<string, number>();
  roundLimit: number;
  number = 1;
  token: string | null = null;
  previousUsage: Usage | null = null;

  private constructor(totalLimit: number) {
    this.totalLimit = totalLimit;
    this.roundLimit = Math.min(totalLimit, ROUND_SIZE);
  }

  static create(model: CatalogModel, wire: any[]): OutputContinuation | null {
    const max = model.continuationLimit && model.continuationLimit > 0 ? model.continuationLimit : null;
    if (!max) return null;
    const raw = wire[WireEncoder.CONFIG]?.[WireEncoder.MAX_TOKENS];
    let requested: number;
    if (raw !== null && raw !== undefined) {
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) return null;
      requested = raw;
    } else {
      requested = model.outputLimit && model.outputLimit > 0 ? model.outputLimit : ROUND_SIZE;
    }
    return new OutputContinuation(Math.min(max, requested));
  }

  request(original: any[]): any[] {
    const body = [...original];
    const config = Array.isArray(original[WireEncoder.CONFIG]) ? [...original[WireEncoder.CONFIG]] : [];
    setSlot(config, WireEncoder.CONTINUE_OUTPUT, 1);
    setSlot(config, WireEncoder.MAX_TOKENS, this.roundLimit);
    setSlot(body, WireEncoder.CONFIG, config);
    setSlot(body, WireEncoder.REQUEST_FLAG, null);
    if (this.token !== null) {
      setSlot(body, WireEncoder.CHECKPOINT, this.token);
    }
    return body;
  }

  advance(next: string, usage: Usage | null): void {
    if (this.number >= 64) throw new GatewayFailure(502, '长输出已达到续写轮数上限。');
    const ceiling = this.roundLimit + Math.min(ROUND_SIZE, this.totalLimit - this.roundLimit);
    if (this.seenCheckpoints.get(next) === ceiling) {
      throw new GatewayFailure(502, '上游重复返回同一续写 token，生成无法继续推进。');
    }
    this.seenCheckpoints.set(next, ceiling);
    this.token = next;
    this.roundLimit = ceiling;
    this.number++;
    if (usage) this.previousUsage = usage;
  }
}

export class OutputRound {
  private checkpoint: string | null = null;
  private requested = false;
  private pendingLength: GenerationChunk | null = null;
  private lengthCheckpoint: string | null = null;
  private usage: Usage | null = null;
  responseId: string | null;

  constructor(
    private readonly continuation: OutputContinuation | null,
    initialResponseId: string | null,
  ) {
    this.responseId = initialResponseId;
  }

  get cumulativeUsage(): Usage | null {
    if (this.usage) {
      return this.continuation?.previousUsage
        ? appendRoundUsage(this.continuation.previousUsage, this.usage)
        : this.usage;
    }
    return this.continuation?.previousUsage ?? null;
  }

  process(chunk: GenerationChunk): GenerationChunk {
    if (!this.continuation && chunk.finish === 'CONTINUATION') {
      throw new GatewayFailure(502, '上游要求续写，但模型目录中没有续写能力。');
    }
    if (!this.responseId) this.responseId = chunk.responseId;
    if (chunk.usage) this.usage = mergeUsage(this.usage, chunk.usage);
    if (!this.continuation) {
      return {
        ...chunk,
        responseId: this.responseId,
        usage: chunk.usage ? this.cumulativeUsage : null,
      };
    }
    if (chunk.checkpoint) {
      this.checkpoint = chunk.checkpoint;
      if (this.pendingLength) this.lengthCheckpoint = chunk.checkpoint;
    }
    if (chunk.finish === 'CONTINUATION') {
      this.requested = true;
      this.pendingLength = null;
    } else if (chunk.finish === 'MAX_TOKENS') {
      if (this.continuation.roundLimit < this.continuation.totalLimit && !this.pendingLength) {
        this.pendingLength = {
          parts: [],
          finish: chunk.finish,
          finishMessage: chunk.finishMessage,
          feedback: null,
          usage: null,
          responseId: null,
          grounding: null,
          checkpoint: null,
        };
        this.lengthCheckpoint = chunk.checkpoint;
      }
    } else if (chunk.finish !== null) {
      this.pendingLength = null;
      this.lengthCheckpoint = null;
    }

    const hidesFinish = this.requested || this.pendingLength !== null;
    return {
      ...chunk,
      finish: hidesFinish ? null : chunk.finish,
      finishMessage: hidesFinish ? null : chunk.finishMessage,
      checkpoint: null,
      usage: chunk.usage ? this.cumulativeUsage : null,
      responseId: this.responseId,
    };
  }

  next(): string | null {
    if (this.requested) {
      if (!this.checkpoint) throw new GatewayFailure(502, '上游要求续写，但响应缺少续写 token。');
      return this.checkpoint;
    }
    return this.pendingLength ? this.lengthCheckpoint : null;
  }

  lengthFinish(): GenerationChunk | null {
    if (!this.requested && this.lengthCheckpoint === null && this.pendingLength) {
      return { ...this.pendingLength, responseId: this.responseId };
    }
    return null;
  }
}
