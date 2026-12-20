import crypto from 'crypto';
import { GatewayFailure } from './errors';
import { cleanToolSchema } from './toolSchema';

export function wire(...entries: Array<[number, unknown]>): any[] {
  let maxIndex = -1;
  for (const [idx, val] of entries) {
    if (val !== null && val !== undefined && idx > maxIndex) maxIndex = idx;
  }
  if (maxIndex < 0) return [];
  const arr: any[] = new Array(maxIndex + 1).fill(null);
  for (const [idx, val] of entries) {
    if (val !== null && val !== undefined) arr[idx] = val;
  }
  return arr;
}

export function setSlot(arr: any[], slot: number, value: unknown): void {
  while (arr.length <= slot) arr.push(null);
  arr[slot] = value === undefined ? null : value;
}

function isPlainObject(v: unknown): v is Record<string, any> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function shaHex(algorithm: string, text: string): string {
  return crypto.createHash(algorithm).update(text, 'utf8').digest('hex');
}

function takeUtf16Safe(str: string, maxChars: number): string {
  if (str.length <= maxChars) return str;
  let end = maxChars;
  if (end > 0) {
    const code = str.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
  }
  return str.slice(0, end);
}

export const WireEncoder = {
  CONFIG: 3,
  PROOF: 4,
  REQUEST_FLAG: 10,
  CHECKPOINT: 16,
  MAX_TOKENS: 3,
  CONTINUE_OUTPUT: 45,

  encode(body: Record<string, any>, model: string): any[] {
    const safetyList = Array.isArray(body.safetySettings) ? body.safetySettings.map(encodeSafety).filter(Boolean) : [];
    const tools = encodeTools(Array.isArray(body.tools) ? body.tools : [], body.toolConfig);
    const contents = Array.isArray(body.contents) ? body.contents.map(encodeContent).filter(Boolean) : [];
    return wire(
      [0, `models/${model}`],
      [1, contents],
      [2, safetyList.length > 0 ? safetyList : null],
      [WireEncoder.CONFIG, encodeConfig(body.generationConfig)],
      [5, encodeContent(body.systemInstruction)],
      [6, tools.length > 0 ? tools : null],
      [WireEncoder.REQUEST_FLAG, 1],
    );
  },

  digest(request: any[]): string {
    const contents = Array.isArray(request[1]) ? request[1] : [];
    const texts: string[] = [];
    for (const content of contents) {
      const parts = Array.isArray(content?.[0]) ? content[0] : [];
      for (const part of parts) {
        const val =
          typeof part?.[1] === 'string'
            ? part[1]
            : typeof part?.[2]?.[1] === 'string'
              ? part[2][1]
              : typeof part?.[8]?.[1] === 'string'
                ? part[8][1]
                : typeof part?.[9]?.[1] === 'string'
                  ? part[9][1]
                  : '';
        texts.push(val);
      }
    }
    return shaHex('sha256', texts.join(' '));
  },

  promptSample(request: any[]): string {
    const contents = Array.isArray(request[1]) ? request[1] : [];
    for (let i = contents.length - 1; i >= 0; i--) {
      const content = contents[i];
      const role = typeof content?.[1] === 'string' ? content[1].trim().toLowerCase() : 'user';
      if (role !== 'user') continue;
      const parts = Array.isArray(content?.[0]) ? content[0] : [];
      for (let j = parts.length - 1; j >= 0; j--) {
        const text = typeof parts[j]?.[1] === 'string' ? parts[j][1].trim() : '';
        if (text.length > 0) return takeUtf16Safe(text, 256);
      }
    }
    return '';
  },
};

function encodeContent(node: any): any[] | null {
  if (!isPlainObject(node) || !Array.isArray(node.parts)) return null;
  const parts = node.parts.map(encodePart).filter(Boolean);
  if (parts.length === 0) return null;
  const role = typeof node.role === 'string' && node.role.trim() ? node.role.trim() : 'user';
  return [parts, role];
}

function encodeInline(data: Record<string, any>): any[] {
  const mime = typeof data.mimeType === 'string' ? data.mimeType : typeof data.mime_type === 'string' ? data.mime_type : '';
  const b64 = typeof data.data === 'string' ? data.data : '';
  return [mime, b64];
}

function encodeStruct(data: any, depth = 0): any[] {
  if (!isPlainObject(data)) return [[]];
  const entries = Object.keys(data)
    .sort()
    .map((key) => [key, encodeScalar(data[key], depth + 1)]);
  return [entries];
}

function encodeScalar(node: any, depth = 0): any[] {
  if (depth >= 64) throw new GatewayFailure(400, 'Tool data is nested too deeply');
  if (node === null || node === undefined) return [0];
  if (Array.isArray(node)) return wire([5, [node.map((item) => encodeScalar(item, depth + 1))]]);
  if (isPlainObject(node)) return wire([4, encodeStruct(node, depth)]);
  if (typeof node === 'string') return wire([2, node]);
  if (typeof node === 'boolean') return wire([3, node]);
  return wire([1, node]);
}

function encodePart(node: any): any[] | null {
  if (!isPlainObject(node)) return null;
  const signature = typeof node.thoughtSignature === 'string' && node.thoughtSignature.length > 0 ? node.thoughtSignature : null;
  if (isPlainObject(node.inlineData)) {
    return wire([2, encodeInline(node.inlineData)], [14, signature]);
  }
  if (isPlainObject(node.fileData)) {
    return wire(
      [5, [typeof node.fileData.mimeType === 'string' ? node.fileData.mimeType : '', typeof node.fileData.fileUri === 'string' ? node.fileData.fileUri : '']],
      [14, signature],
    );
  }
  if (isPlainObject(node.functionCall)) {
    const fc = node.functionCall;
    return wire(
      [
        10,
        wire(
          [0, typeof fc.name === 'string' ? fc.name : ''],
          [1, encodeStruct(fc.args)],
          [2, typeof fc.id === 'string' && fc.id.length > 0 ? fc.id : null],
        ),
      ],
      [14, signature],
    );
  }
  if (isPlainObject(node.functionResponse)) {
    const fr = node.functionResponse;
    const inlineParts = Array.isArray(fr.parts)
      ? fr.parts.map((e: any) => (isPlainObject(e?.inlineData) ? [encodeInline(e.inlineData)] : null)).filter(Boolean)
      : [];
    return wire(
      [
        11,
        wire(
          [0, typeof fr.name === 'string' ? fr.name : ''],
          [1, encodeStruct(fr.response)],
          [2, typeof fr.id === 'string' && fr.id.length > 0 ? fr.id : null],
          [7, inlineParts.length > 0 ? inlineParts : null],
        ),
      ],
      [14, signature],
    );
  }
  if (isPlainObject(node.executableCode)) {
    const lang = typeof node.executableCode.language === 'string' && node.executableCode.language.toUpperCase() === 'PYTHON' ? 1 : 0;
    return wire([8, [lang, typeof node.executableCode.code === 'string' ? node.executableCode.code : '']], [14, signature]);
  }
  if (isPlainObject(node.codeExecutionResult)) {
    const out = typeof node.codeExecutionResult.outcome === 'string' ? node.codeExecutionResult.outcome.toUpperCase() : '';
    const outcome = out === 'OUTCOME_FAILED' ? 2 : out === 'OUTCOME_DEADLINE_EXCEEDED' ? 3 : 1;
    return wire([9, [outcome, typeof node.codeExecutionResult.output === 'string' ? node.codeExecutionResult.output : '']], [14, signature]);
  }
  const thought = node.thought === true;
  const text = typeof node.text === 'string' ? node.text : null;
  if (text === null && signature === null && !thought) return null;
  return wire([1, text ?? ''], [12, thought ? 1 : null], [14, signature]);
}

const SAFETY_CATEGORIES = ['HARASSMENT', 'HATE_SPEECH', 'SEXUALLY_EXPLICIT', 'DANGEROUS_CONTENT'];
const SAFETY_THRESHOLDS = ['BLOCK_LOW_AND_ABOVE', 'BLOCK_MEDIUM_AND_ABOVE', 'BLOCK_ONLY_HIGH', 'BLOCK_NONE', 'OFF'];

function encodeSafety(node: any): any[] | null {
  if (!isPlainObject(node)) return null;
  const catStr = typeof node.category === 'string' ? node.category.trim().toUpperCase().replace(/^HARM_CATEGORY_/, '') : '';
  const thrStr = typeof node.threshold === 'string' ? node.threshold.trim().toUpperCase() : '';
  const category = SAFETY_CATEGORIES.indexOf(catStr);
  const threshold = SAFETY_THRESHOLDS.indexOf(thrStr);
  if (category < 0 || threshold < 0) return null;
  return wire([2, category + 7], [3, threshold + 1]);
}

function asNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function encodeMediaResolution(node: unknown): number | null {
  if (typeof node === 'number' && Number.isFinite(node)) return node;
  if (typeof node !== 'string') return null;
  switch (node.trim().toUpperCase()) {
    case 'MEDIA_RESOLUTION_UNSPECIFIED': return 0;
    case 'MEDIA_RESOLUTION_LOW': return 1;
    case 'MEDIA_RESOLUTION_MEDIUM': return 2;
    case 'MEDIA_RESOLUTION_HIGH': return 3;
    default: return null;
  }
}

const THINKING_LEVEL_CODES: Record<string, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  MINIMAL: 4,
  XHIGH: 6,
};

function encodeThinking(node: any): any[] | null {
  if (!isPlainObject(node)) return null;
  const rawLevel = typeof node.thinkingLevel === 'string' ? node.thinkingLevel : typeof node.thinking_level === 'string' ? node.thinking_level : null;
  const level = rawLevel ? THINKING_LEVEL_CODES[rawLevel.trim().toUpperCase()] ?? null : null;
  const rawBudget = typeof node.thinkingBudget === 'number' ? node.thinkingBudget : typeof node.thinking_budget === 'number' ? node.thinking_budget : null;
  const budget = rawBudget !== null && Number.isInteger(rawBudget) ? rawBudget : null;
  const include = typeof node.includeThoughts === 'boolean' ? node.includeThoughts : typeof node.include_thoughts === 'boolean' ? node.include_thoughts : null;
  const mode = include !== null ? (include && (level !== null || budget !== 0) ? 1 : 0) : null;
  const encoded = wire([0, mode], [1, level === null && budget !== null && budget >= -1 ? budget : null], [3, level]);
  return encoded.length > 0 ? encoded : null;
}

function encodeConfig(node: any): any[] | null {
  if (!isPlainObject(node)) return null;
  const stop = Array.isArray(node.stopSequences) ? node.stopSequences.filter((s: any) => typeof s === 'string' && s.length > 0) : [];
  const schema = isPlainObject(node.responseSchema)
    ? node.responseSchema
    : isPlainObject(node.responseJsonSchema)
      ? node.responseJsonSchema
      : null;
  const modalities = Array.isArray(node.responseModalities)
    ? node.responseModalities.filter((m: any) => typeof m === 'string').map((m: string) => m.toUpperCase())
    : [];
  const image = modalities.includes('IMAGE') ? wire([0, 1], [1, modalities.includes('TEXT') ? 1 : null]) : null;
  const encoded = wire(
    [1, stop.length > 0 ? stop : null],
    [WireEncoder.MAX_TOKENS, asNumber(node.maxOutputTokens)],
    [4, asNumber(node.temperature)],
    [5, asNumber(node.topP)],
    [6, asNumber(node.topK)],
    [7, typeof node.responseMimeType === 'string' && node.responseMimeType.length > 0 ? node.responseMimeType : null],
    [8, schema && Object.keys(schema).length > 0 ? encodeSchema(cleanToolSchema(schema)) : null],
    [9, asNumber(node.presencePenalty)],
    [10, asNumber(node.frequencyPenalty)],
    [14, image],
    [16, encodeThinking(node.thinkingConfig ?? node.thinking_config)],
    [17, encodeMediaResolution(node.mediaResolution)],
  );
  return encoded.length > 0 ? encoded : null;
}

function encodeTools(tools: any[], configuration: any): any[] {
  const result: any[] = [];
  const builtin: any[] = [];
  const functions: any[][] = [];

  for (const tool of tools) {
    if (!isPlainObject(tool)) continue;
    if (tool.codeExecution != null) result.push(wire([0, builtin]));
    if (tool.googleSearch != null) result.push(wire([3, wire([1, [builtin]])]));
    if (tool.googleMaps != null) result.push(wire([10, builtin]));
    if (tool.urlContext != null) result.push(wire([7, builtin]));
    const declarations = Array.isArray(tool.functionDeclarations)
      ? tool.functionDeclarations
      : Array.isArray(tool.function_declarations)
        ? tool.function_declarations
        : [];
    for (const decl of declarations) {
      if (!isPlainObject(decl)) continue;
      const name = typeof decl.name === 'string' ? decl.name.trim() : '';
      if (!name) continue;
      const params = [decl.parameters, decl.parametersJsonSchema, decl.parameters_json_schema].find(isPlainObject) ?? null;
      functions.push(
        wire(
          [0, name],
          [1, typeof decl.description === 'string' && decl.description.length > 0 ? decl.description : null],
          [2, params && Object.keys(params).length > 0 ? encodeSchema(cleanToolSchema(params)) : null],
        ),
      );
    }
  }

  const callConfig = isPlainObject(configuration?.functionCallingConfig)
    ? configuration.functionCallingConfig
    : isPlainObject(configuration?.function_calling_config)
      ? configuration.function_calling_config
      : null;
  const rawAllowed = Array.isArray(callConfig?.allowedFunctionNames)
    ? callConfig.allowedFunctionNames
    : Array.isArray(callConfig?.allowed_function_names)
      ? callConfig.allowed_function_names
      : [];
  const allowed = new Set(rawAllowed.filter((s: any) => typeof s === 'string').map((s: string) => s.trim()));
  const filtered = allowed.size === 0 ? functions : functions.filter((f) => allowed.has(f[0]));
  const mode = typeof callConfig?.mode === 'string' ? callConfig.mode.toUpperCase() : '';
  if (mode !== 'NONE' && filtered.length > 0) {
    result.push(wire([1, filtered]));
  }
  return result;
}

const SCHEMA_TYPES = ['', 'STRING', 'NUMBER', 'INTEGER', 'BOOLEAN', 'ARRAY', 'OBJECT', 'NULL'];

function encodeSchema(node: Record<string, any>): any[] {
  const enums = Array.isArray(node.enum) ? node.enum : [];
  let type = 0;
  if (typeof node.type === 'string') {
    type = Math.max(0, SCHEMA_TYPES.indexOf(node.type.toUpperCase()));
  } else if (isPlainObject(node.properties)) {
    type = 6;
  } else if (isPlainObject(node.items)) {
    type = 5;
  } else if (enums.length > 0) {
    if (enums.every((e: any) => typeof e === 'boolean')) type = 4;
    else if (enums.every((e: any) => typeof e === 'number' && Number.isInteger(e))) type = 3;
    else if (enums.every((e: any) => typeof e === 'number')) type = 2;
    else type = 1;
  }

  const properties = isPlainObject(node.properties) ? node.properties : {};
  const rawOrder = Array.isArray(node.propertyOrdering) ? node.propertyOrdering : [];
  const order = [...new Set(rawOrder.filter((k: any) => typeof k === 'string' && k in properties))] as string[];
  const names = [...order, ...Object.keys(properties).filter((k) => !order.includes(k)).sort()];
  const encodedProps = names
    .map((name) => (isPlainObject(properties[name]) ? [name, encodeSchema(properties[name])] : null))
    .filter(Boolean);

  const items = isPlainObject(node.items) ? encodeSchema(node.items) : type === 5 ? [0] : null;
  const alternatives = Array.isArray(node.anyOf)
    ? node.anyOf.filter(isPlainObject).map((b: Record<string, any>) => encodeSchema(b))
    : [];

  return wire(
    [0, type],
    [1, typeof node.format === 'string' ? node.format : null],
    [2, typeof node.description === 'string' ? node.description : null],
    [3, typeof node.nullable === 'boolean' ? node.nullable : null],
    [4, enums.length > 0 ? enums.map((e: any) => (typeof e === 'string' ? e : String(e))) : null],
    [5, items],
    [6, encodedProps.length > 0 ? encodedProps : null],
    [7, Array.isArray(node.required) ? node.required : null],
    [8, asNumber(node.minProperties)],
    [9, asNumber(node.maxProperties)],
    [10, asNumber(node.minimum)],
    [11, asNumber(node.maximum)],
    [12, asNumber(node.minLength)],
    [13, asNumber(node.maxLength)],
    [14, typeof node.pattern === 'string' ? node.pattern : null],
    [15, node.example !== undefined && node.example !== null ? encodeScalar(node.example) : null],
    [17, alternatives.length > 0 ? alternatives : null],
    [20, asNumber(node.maxItems)],
    [21, asNumber(node.minItems)],
    [22, order.length > 0 ? order : null],
  );
}
