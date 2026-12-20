import crypto from 'crypto';
import { ApiProtocol } from '../shared/types';
import { effectiveThinkingLevels, ModelSpec, supportsThinkingLevelControl, supportsThinkingVariant } from './catalog';
import { GatewayFailure } from './errors';

function isPlainObject(v: unknown): v is Record<string, any> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function generateToolCallId(): string {
  return 'call_' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
}

export class ThoughtSignatures {
  private readonly entries = new Map<string, { signature: string; expiration: number }>();

  put(model: string, id: string, signature: string | null | undefined): void {
    if (!id.trim() || !signature || !signature.trim() || signature.length > 65_536) return;
    const key = `${model}\0${id}`;
    this.entries.delete(key);
    this.entries.set(key, { signature, expiration: Date.now() + 7_200_000 });
    while (this.entries.size > 512) {
      const firstKey = this.entries.keys().next().value;
      if (firstKey !== undefined) this.entries.delete(firstKey);
    }
  }

  get(model: string, id: string): string | null {
    const key = `${model}\0${id}`;
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiration > Date.now()) {
      this.entries.delete(key);
      this.entries.set(key, entry);
      return entry.signature;
    }
    this.entries.delete(key);
    return null;
  }
}

type GeminiContextKey =
  | 'REQUEST'
  | 'GENERATION'
  | 'THINKING'
  | 'CONTENT'
  | 'RESPONSE'
  | 'PART'
  | 'MEDIA'
  | 'TOOL'
  | 'DECLARATION'
  | 'TOOL_CONFIG'
  | 'FUNCTION_CALLING';

const CONTEXT_ALIASES: Record<GeminiContextKey, Record<string, string>> = {
  REQUEST: {
    system_instruction: 'systemInstruction',
    safety_settings: 'safetySettings',
    generation_config: 'generationConfig',
    tool_config: 'toolConfig',
  },
  GENERATION: {
    stop_sequences: 'stopSequences',
    max_output_tokens: 'maxOutputTokens',
    top_p: 'topP',
    top_k: 'topK',
    response_mime_type: 'responseMimeType',
    response_schema: 'responseSchema',
    response_json_schema: 'responseJsonSchema',
    response_modalities: 'responseModalities',
    media_resolution: 'mediaResolution',
    thinking_config: 'thinkingConfig',
  },
  THINKING: {
    include_thoughts: 'includeThoughts',
    thinking_level: 'thinkingLevel',
    thinking_budget: 'thinkingBudget',
  },
  CONTENT: {},
  RESPONSE: {},
  PART: {
    inline_data: 'inlineData',
    file_data: 'fileData',
    function_call: 'functionCall',
    function_response: 'functionResponse',
    executable_code: 'executableCode',
    code_execution_result: 'codeExecutionResult',
    thought_signature: 'thoughtSignature',
  },
  MEDIA: { mime_type: 'mimeType', file_uri: 'fileUri' },
  TOOL: {
    function_declarations: 'functionDeclarations',
    google_search: 'googleSearch',
    code_execution: 'codeExecution',
    google_maps: 'googleMaps',
    url_context: 'urlContext',
  },
  DECLARATION: { parameters_json_schema: 'parametersJsonSchema' },
  TOOL_CONFIG: { function_calling_config: 'functionCallingConfig' },
  FUNCTION_CALLING: { allowed_function_names: 'allowedFunctionNames' },
};

function childContext(ctx: GeminiContextKey, key: string): GeminiContextKey | null {
  switch (ctx) {
    case 'REQUEST':
      if (key === 'generationConfig') return 'GENERATION';
      if (key === 'contents' || key === 'systemInstruction') return 'CONTENT';
      if (key === 'tools') return 'TOOL';
      if (key === 'toolConfig') return 'TOOL_CONFIG';
      return null;
    case 'GENERATION':
      return key === 'thinkingConfig' ? 'THINKING' : null;
    case 'CONTENT':
    case 'RESPONSE':
      return key === 'parts' ? 'PART' : null;
    case 'PART':
      if (key === 'inlineData' || key === 'fileData') return 'MEDIA';
      if (key === 'functionResponse') return 'RESPONSE';
      return null;
    case 'TOOL':
      return key === 'functionDeclarations' ? 'DECLARATION' : null;
    case 'TOOL_CONFIG':
      return key === 'functionCallingConfig' ? 'FUNCTION_CALLING' : null;
    default:
      return null;
  }
}

function normalizeGemini(raw: Record<string, any>, ctx: GeminiContextKey): Record<string, any> {
  const aliases = CONTEXT_ALIASES[ctx];
  const out: Record<string, any> = {};
  for (const [key, field] of Object.entries(raw)) {
    const canonical = aliases[key] ?? key;
    if (canonical !== key && raw[canonical] !== null && raw[canonical] !== undefined) continue;
    if (
      canonical === key &&
      (field === null || field === undefined) &&
      Object.entries(aliases).some(([alias, target]) => target === key && raw[alias] !== null && raw[alias] !== undefined)
    ) {
      continue;
    }
    const child = childContext(ctx, canonical);
    if (!child) {
      out[canonical] = field;
    } else if (isPlainObject(field)) {
      out[canonical] = normalizeGemini(field, child);
    } else if (Array.isArray(field)) {
      out[canonical] = field.map((item) => (isPlainObject(item) ? normalizeGemini(item, child) : item));
    } else {
      out[canonical] = field;
    }
  }
  return out;
}

function legacyThinkingBudget(level: string): number | null {
  switch (level) {
    case 'MINIMAL': return 1;
    case 'LOW': return 1024;
    case 'MEDIUM': return 16_000;
    case 'HIGH':
    case 'XHIGH':
    case 'MAX': return 32_000;
    default: return null;
  }
}

function textParts(content: any): string[] {
  if (typeof content === 'string') return content.trim() ? [content] : [];
  if (Array.isArray(content)) {
    return content
      .map((item) => (typeof item?.text === 'string' && item.text.trim() ? item.text : null))
      .filter((t): t is string => t !== null);
  }
  return [];
}

function parseDataUri(url: unknown): Record<string, any> | null {
  if (typeof url !== 'string' || !url.startsWith('data:')) return null;
  const comma = url.indexOf(',');
  if (comma < 12 || comma === url.length - 1) return null;
  const header = url.slice(5, comma);
  if (!header.endsWith(';base64')) return null;
  const mime = header.slice(0, -7).trim() || 'application/octet-stream';
  return { inlineData: { mimeType: mime, data: url.slice(comma + 1) } };
}

function openAIContent(content: any): Record<string, any>[] {
  const simple = typeof content === 'string' ? content : typeof content?.text === 'string' ? content.text : null;
  if (simple !== null) return simple.length > 0 ? [{ text: simple }] : [];
  if (!Array.isArray(content)) return [];
  const parts: Record<string, any>[] = [];
  for (const block of content) {
    if (!isPlainObject(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
      parts.push({ text: block.text });
    } else if (block.type === 'image_url') {
      const part = parseDataUri(typeof block.image_url === 'string' ? block.image_url : block.image_url?.url);
      if (part) parts.push(part);
    } else if (block.type === 'input_audio' && isPlainObject(block.input_audio)) {
      const audio = block.input_audio;
      const data = typeof audio.data === 'string' ? audio.data.trim() : '';
      if (!data) continue;
      const uriPart = parseDataUri(data);
      if (uriPart) {
        parts.push(uriPart);
      } else {
        const mime =
          (typeof audio.mime_type === 'string' && audio.mime_type) ||
          (typeof audio.mimeType === 'string' && audio.mimeType) ||
          `audio/${typeof audio.format === 'string' ? audio.format : 'wav'}`;
        parts.push({ inlineData: { mimeType: mime, data } });
      }
    }
  }
  return parts;
}

function convertOpenAIToolResult(id: string, name: string, body: any): Record<string, any>[] {
  const input = Array.isArray(body) ? textParts(body).join('\n') : body;
  let parsed: any = input;
  if (typeof input === 'string' && input.trim()) {
    try {
      parsed = JSON.parse(input);
    } catch {
      parsed = input;
    }
  }
  const response = isPlainObject(parsed) ? parsed : { result: parsed ?? '' };
  const media = openAIContent(body).filter((p) => p.inlineData !== undefined);
  const fr: Record<string, any> = { name, response };
  if (id) fr.id = id;
  return [{ functionResponse: fr }, ...media];
}

function convertOpenAIThinking(request: Record<string, any>, spec: ModelSpec): Record<string, any> {
  const extra = isPlainObject(request.extra_body) ? request.extra_body : {};
  const google = isPlainObject(extra.google?.thinking_config)
    ? extra.google.thinking_config
    : isPlainObject(extra.google?.thinkingConfig)
      ? extra.google.thinkingConfig
      : {};
  const candidates = [request, extra, google];
  const explicit = request.thinking ?? extra.thinking;
  const type = typeof explicit?.type === 'string' ? explicit.type.trim().toLowerCase() : null;

  const firstStr = (...keys: string[]) => {
    for (const c of candidates) {
      for (const k of keys) {
        if (typeof c?.[k] === 'string') return c[k] as string;
      }
    }
    return null;
  };
  const firstInt = (...keys: string[]) => {
    for (const c of candidates) {
      for (const k of keys) {
        if (typeof c?.[k] === 'number' && Number.isInteger(c[k])) return c[k] as number;
      }
    }
    return null;
  };
  const firstBool = (...keys: string[]) => {
    for (const c of candidates) {
      for (const k of keys) {
        if (typeof c?.[k] === 'boolean') return c[k] as boolean;
      }
    }
    return null;
  };

  const level = firstStr('thinking_level', 'thinkingLevel');
  const budget = firstInt('thinking_budget', 'thinkingBudget');
  const include = firstBool('include_thoughts', 'includeThoughts');
  const effort =
    firstStr('reasoning_effort') ??
    (typeof request.reasoning?.effort === 'string' ? request.reasoning.effort : null) ??
    (typeof extra.reasoning?.effort === 'string' ? extra.reasoning.effort : null);

  const supportsLevels = supportsThinkingLevelControl(spec.model);
  const levels = effectiveThinkingLevels(spec.model);

  const control = (raw: string): Record<string, any> => {
    const normalized = raw.trim().toUpperCase();
    if (normalized === 'NONE') return { includeThoughts: false, thinkingBudget: 0 };
    if (supportsLevels) {
      let resolved = normalized;
      if (normalized === 'MAX') {
        resolved = supportsThinkingVariant(spec.model, 'HIGH') ? 'HIGH' : levels[levels.length - 1];
      } else if (normalized === 'XHIGH') {
        resolved = supportsThinkingVariant(spec.model, 'XHIGH')
          ? 'XHIGH'
          : supportsThinkingVariant(spec.model, 'HIGH')
            ? 'HIGH'
            : levels[levels.length - 1];
      }
      return { includeThoughts: include ?? true, thinkingLevel: resolved };
    }
    const b = legacyThinkingBudget(normalized);
    return { includeThoughts: include ?? true, ...(b !== null ? { thinkingBudget: b } : {}) };
  };

  if (type === 'disabled') return control('none');
  if (type === 'enabled') {
    const tokens =
      typeof explicit?.budget_tokens === 'number' && Number.isInteger(explicit.budget_tokens)
        ? explicit.budget_tokens
        : typeof explicit?.budgetTokens === 'number' && Number.isInteger(explicit.budgetTokens)
          ? explicit.budgetTokens
          : null;
    if (tokens === null && supportsLevels) {
      return control(supportsThinkingVariant(spec.model, 'HIGH') ? 'high' : levels[levels.length - 1]);
    }
    return { includeThoughts: include ?? tokens !== 0, thinkingBudget: tokens ?? 1024 };
  }
  if (type === 'adaptive') return control(effort ?? 'high');
  if (isPlainObject(explicit)) return { includeThoughts: include ?? true };
  if (level !== null) return control(level);
  if (budget !== null) return { includeThoughts: include ?? budget !== 0, thinkingBudget: budget };
  if (effort !== null) return control(effort);
  return { includeThoughts: include ?? true };
}

function convertOpenAITools(request: Record<string, any>): Record<string, any>[] {
  const result: Record<string, any>[] = [];
  let search = isPlainObject(request.web_search_options);
  const declarations: Record<string, any>[] = [];
  const rawTools = Array.isArray(request.tools) ? request.tools : [];
  for (const tool of rawTools) {
    if (!isPlainObject(tool)) continue;
    const type = typeof tool.type === 'string' ? tool.type.toLowerCase() : '';
    if (type === 'google_search' || tool.googleSearch != null) {
      search = true;
      continue;
    }
    if (type !== 'function' || !isPlainObject(tool.function)) continue;
    const name = typeof tool.function.name === 'string' ? tool.function.name.trim() : '';
    if (!name) continue;
    const decl: Record<string, any> = { name };
    if (typeof tool.function.description === 'string') decl.description = tool.function.description;
    if (tool.function.parameters != null) decl.parameters = tool.function.parameters;
    declarations.push(decl);
  }
  if (search) result.push({ googleSearch: {} });
  if (declarations.length > 0) result.push({ functionDeclarations: declarations });
  return result;
}

function convertOpenAIToolChoice(choice: any): Record<string, any> | undefined {
  if (choice === null || choice === undefined) return undefined;
  const instruction = typeof choice === 'string' ? choice : typeof choice?.type === 'string' ? choice.type : null;
  const name = typeof choice?.function?.name === 'string' && choice.function.name.trim() ? choice.function.name.trim() : null;
  const lower = instruction?.toLowerCase();
  const mode = lower === 'none' ? 'NONE' : lower === 'auto' ? 'AUTO' : lower === 'function' || lower === 'required' ? 'ANY' : 'VALIDATED';
  const cfg: Record<string, any> = { mode };
  if (name) cfg.allowedFunctionNames = [name];
  return { functionCallingConfig: cfg };
}

function convertOpenAIMessages(request: Record<string, any>, spec: ModelSpec): Record<string, any> {
  const messages = Array.isArray(request.messages) ? request.messages : [];
  if (messages.length === 0) throw new GatewayFailure(400, 'messages must be a non-empty array');

  const system: string[] = [];
  const contents: Record<string, any>[] = [];
  const namesById = new Map<string, string>();
  const onlySystem = messages.every((m: any) => {
    const r = typeof m?.role === 'string' ? m.role.trim().toLowerCase() : '';
    return r === 'system' || r === 'developer';
  });

  let collectingSystem = true;
  for (const message of messages) {
    if (!isPlainObject(message)) continue;
    const role = typeof message.role === 'string' ? message.role.trim().toLowerCase() : '';
    if (collectingSystem && !onlySystem && (role === 'system' || role === 'developer')) {
      system.push(...textParts(message.content));
      continue;
    }
    collectingSystem = false;

    if (role === 'tool') {
      const id = typeof message.tool_call_id === 'string' ? message.tool_call_id : '';
      const name =
        (typeof message.name === 'string' && message.name.trim() ? message.name.trim() : null) ??
        namesById.get(id) ??
        'tool';
      const parts = convertOpenAIToolResult(id, name, message.content);
      const last = contents[contents.length - 1];
      if (last?.role === 'user' && Array.isArray(last.parts) && last.parts[0]?.functionResponse) {
        contents[contents.length - 1] = { role: 'user', parts: [...last.parts, ...parts] };
      } else {
        contents.push({ role: 'user', parts });
      }
      continue;
    }

    const parts = openAIContent(message.content);
    if (Array.isArray(message.tool_calls)) {
      for (const tool of message.tool_calls) {
        const name = typeof tool?.function?.name === 'string' ? tool.function.name.trim() : '';
        if (!name) continue;
        const id = typeof tool?.id === 'string' ? tool.id : '';
        if (id) namesById.set(id, name);
        let args: Record<string, any> = {};
        const rawArgs = tool?.function?.arguments;
        if (isPlainObject(rawArgs)) {
          args = rawArgs;
        } else if (typeof rawArgs === 'string') {
          try {
            const p = JSON.parse(rawArgs);
            if (isPlainObject(p)) args = p;
          } catch {
            // keep empty
          }
        }
        const fc: Record<string, any> = { name, args };
        if (id) fc.id = id;
        parts.push({ functionCall: fc });
      }
    }
    if (parts.length === 0) continue;
    contents.push({
      role: role === 'assistant' || role === 'model' ? 'model' : 'user',
      parts,
    });
  }

  const tools = convertOpenAITools(request);
  const format = isPlainObject(request.response_format) ? request.response_format : null;
  const stops: string[] =
    typeof request.stop === 'string'
      ? request.stop.length > 0 ? [request.stop] : []
      : Array.isArray(request.stop)
        ? request.stop.filter((s: any) => typeof s === 'string' && s.length > 0)
        : [];

  const generationConfig: Record<string, any> = {
    thinkingConfig: convertOpenAIThinking(request, spec),
  };
  if (request.temperature != null) generationConfig.temperature = request.temperature;
  if (request.top_p != null) generationConfig.topP = request.top_p;
  if (request.top_k != null) generationConfig.topK = request.top_k;
  const maxTokens = request.max_completion_tokens ?? request.max_tokens;
  if (maxTokens != null) generationConfig.maxOutputTokens = maxTokens;
  if (stops.length > 0) generationConfig.stopSequences = stops;
  if (format?.type === 'json_object' || format?.type === 'json_schema') {
    generationConfig.responseMimeType = 'application/json';
  }
  if (format?.json_schema?.schema != null) {
    generationConfig.responseSchema = format.json_schema.schema;
  }

  const out: Record<string, any> = { contents, generationConfig };
  if (system.length > 0) {
    out.systemInstruction = { role: 'user', parts: [{ text: system.join('\n\n') }] };
  }
  if (tools.length > 0) out.tools = tools;
  const tc = convertOpenAIToolChoice(request.tool_choice);
  if (tc) out.toolConfig = tc;
  return out;
}

function injectThoughtSignatures(contents: any[], model: string, signatures: ThoughtSignatures): any[] {
  let lastUser = -1;
  for (let i = contents.length - 1; i >= 0; i--) {
    const c = contents[i];
    if (
      typeof c?.role === 'string' &&
      c.role.toLowerCase() === 'user' &&
      Array.isArray(c.parts) &&
      c.parts.length > 0 &&
      !c.parts.some((p: any) => isPlainObject(p?.functionResponse))
    ) {
      lastUser = i;
      break;
    }
  }
  const requires =
    model.startsWith('gemini-3') ||
    model.startsWith('gemini-4') ||
    model === 'gemini-helium';
  return contents.map((content, index) => {
    if (!isPlainObject(content) || !Array.isArray(content.parts)) return content;
    let first = true;
    const parts = content.parts.map((part: any) => {
      if (!isPlainObject(part) || !isPlainObject(part.functionCall)) return part;
      const fallback = first && requires && index > lastUser;
      first = false;
      if (typeof part.thoughtSignature === 'string' && part.thoughtSignature.trim()) return part;
      const callId = typeof part.functionCall.id === 'string' ? part.functionCall.id : '';
      const sig = signatures.get(model, callId) ?? (fallback ? 'context_engineering_is_the_way_to_go' : null);
      return sig ? { ...part, thoughtSignature: sig } : part;
    });
    return { ...content, parts };
  });
}

export const RequestConversion = {
  toGemini(protocol: ApiProtocol, raw: Record<string, any>, spec: ModelSpec, signatures: ThoughtSignatures): Record<string, any> {
    const converted = protocol === 'GEMINI' ? normalizeGemini(raw, 'REQUEST') : convertOpenAIMessages(raw, spec);
    const contents = Array.isArray(converted.contents) ? converted.contents : [];
    if (contents.length === 0) throw new GatewayFailure(400, 'No valid conversation messages found');

    const config: Record<string, any> = isPlainObject(converted.generationConfig) ? { ...converted.generationConfig } : {};
    delete config.presencePenalty;
    delete config.frequencyPenalty;

    const rawThinking = isPlainObject(config.thinkingConfig)
      ? config.thinkingConfig
      : isPlainObject(config.thinking_config)
        ? config.thinking_config
        : {};
    delete config.thinkingConfig;
    delete config.thinking_config;
    const thinking: Record<string, any> = { ...rawThinking };

    if (typeof thinking.includeThoughts !== 'boolean') thinking.includeThoughts = true;
    const reqLevelRaw = thinking.thinkingLevel ?? thinking.thinking_level;
    delete thinking.thinkingLevel;
    delete thinking.thinking_level;
    const requestedLevel = typeof reqLevelRaw === 'string' && reqLevelRaw.trim() ? reqLevelRaw.trim().toUpperCase() : null;

    if (typeof thinking.thinking_budget === 'number' && thinking.thinkingBudget === undefined) {
      thinking.thinkingBudget = thinking.thinking_budget;
    }
    delete thinking.thinking_budget;

    const budget = typeof thinking.thinkingBudget === 'number' && Number.isInteger(thinking.thinkingBudget) ? thinking.thinkingBudget : null;
    const level = spec.thinking ?? requestedLevel;

    if (requestedLevel === 'NONE' || budget === 0) {
      thinking.includeThoughts = false;
      thinking.thinkingBudget = 0;
    } else if (supportsThinkingLevelControl(spec.model)) {
      if (level && supportsThinkingVariant(spec.model, level)) {
        thinking.thinkingLevel = level;
        delete thinking.thinkingBudget;
      }
    } else if (level && (spec.thinking !== null || budget === null)) {
      const legacy = legacyThinkingBudget(level);
      if (legacy !== null) thinking.thinkingBudget = legacy;
    }

    config.thinkingConfig = thinking;
    return {
      ...converted,
      contents: injectThoughtSignatures(contents, spec.model.name, signatures),
      generationConfig: config,
    };
  },
};
