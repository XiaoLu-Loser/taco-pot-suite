const SCHEMA_FIELDS = new Set([
  'type', 'format', 'description', 'nullable', 'enum', 'items', 'properties', 'required',
  'minProperties', 'maxProperties', 'minimum', 'maximum', 'minLength', 'maxLength',
  'minItems', 'maxItems', 'pattern', 'example', 'anyOf', 'oneOf', 'allOf', 'propertyOrdering',
]);

function isPlainObject(v: unknown): v is Record<string, any> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function mergeBranch(target: Record<string, any>, branch: Record<string, any>): void {
  for (const [key, field] of Object.entries(branch)) {
    if (key === 'properties' && isPlainObject(field)) {
      const props = isPlainObject(target.properties) ? { ...target.properties } : {};
      for (const [name, prop] of Object.entries(field)) {
        if (isPlainObject(props[name]) && isPlainObject(prop)) {
          const merged = { ...props[name] };
          mergeBranch(merged, prop);
          props[name] = merged;
        } else {
          props[name] = prop;
        }
      }
      target.properties = props;
    } else if (key === 'items' && isPlainObject(field)) {
      if (isPlainObject(target.items)) {
        const merged = { ...target.items };
        mergeBranch(merged, field);
        target.items = merged;
      } else {
        target.items = field;
      }
    } else if (key === 'required' && Array.isArray(field)) {
      const existing = Array.isArray(target.required) ? target.required : [];
      target.required = [...new Set([...existing, ...field])];
    } else if (target[key] === undefined) {
      target[key] = field;
    }
  }
}

function filterRequired(schema: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = { ...schema };
  const props = isPlainObject(schema.properties) ? schema.properties : null;
  if (props) {
    const nextProps: Record<string, any> = {};
    for (const [k, v] of Object.entries(props)) {
      nextProps[k] = isPlainObject(v) ? filterRequired(v) : v;
    }
    result.properties = nextProps;
  }
  const required = Array.isArray(schema.required)
    ? [...new Set(schema.required.filter((r: any) => typeof r === 'string' && props && r in props))]
    : [];
  if (required.length === 0) {
    delete result.required;
  } else {
    result.required = required;
  }
  if (isPlainObject(schema.items)) {
    result.items = filterRequired(schema.items);
  }
  if (Array.isArray(schema.anyOf)) {
    result.anyOf = schema.anyOf.map((b: any) => (isPlainObject(b) ? filterRequired(b) : b));
  }
  return result;
}

export function cleanToolSchema(root: Record<string, any>): Record<string, any> {
  let remaining = 4096;

  function resolveRef(pointer: string): Record<string, any> | null {
    const parts = pointer.slice(2).split('/');
    let current: any = root;
    for (const part of parts) {
      if (current == null) return null;
      const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
      if (Array.isArray(current)) {
        const idx = Number(key);
        current = Number.isInteger(idx) ? current[idx] : undefined;
      } else if (isPlainObject(current)) {
        current = current[key];
      } else {
        return null;
      }
    }
    return isPlainObject(current) ? current : null;
  }

  function clean(node: Record<string, any>, depth: number, refs: Set<string>): Record<string, any> {
    if (depth >= 24 || remaining-- <= 0) return {};
    const ref = typeof node.$ref === 'string' ? node.$ref : null;
    const refTarget = ref && ref.startsWith('#/') && !refs.has(ref) ? resolveRef(ref) : null;
    const branchRefs = refTarget && ref ? new Set([...refs, ref]) : refs;

    const result: Record<string, any> = {};
    for (const [k, v] of Object.entries(node)) {
      if (SCHEMA_FIELDS.has(k)) result[k] = v;
    }

    const props = isPlainObject(result.properties) ? result.properties : null;
    delete result.properties;
    if (props) {
      const cleanedProps: Record<string, any> = {};
      for (const [name, prop] of Object.entries(props)) {
        if (remaining <= 0) break;
        if (isPlainObject(prop)) cleanedProps[name] = clean(prop, depth + 1, refs);
      }
      result.properties = cleanedProps;
    }

    if (isPlainObject(node.items)) {
      result.items = clean(node.items, depth + 1, refs);
    } else {
      delete result.items;
    }

    const anyOf = result.anyOf;
    delete result.anyOf;
    const oneOf = result.oneOf;
    delete result.oneOf;
    const union = Array.isArray(oneOf) ? oneOf : Array.isArray(anyOf) ? anyOf : [];
    const branches: Record<string, any>[] = [];
    for (const opt of union) {
      if (remaining <= 0) break;
      if (isPlainObject(opt)) branches.push(clean(opt, depth + 1, refs));
    }

    if (Array.isArray(result.type)) {
      const types = result.type.filter((t: any) => typeof t === 'string').map((t: string) => t.toUpperCase());
      const concrete = [...new Set(types.filter((t: string) => t !== 'NULL'))];
      if (types.includes('NULL') && concrete.length > 0) result.nullable = true;
      if (concrete.length === 0) {
        result.type = 'NULL';
      } else if (concrete.length === 1) {
        result.type = concrete[0];
      } else {
        delete result.type;
        result.anyOf = concrete.map((t) => ({ type: t }));
      }
    } else if (typeof result.type === 'string') {
      result.type = result.type.toUpperCase();
    }

    if (branches.length > 0) {
      const concrete = branches.filter((b) => b.type !== 'NULL');
      if (concrete.length < branches.length && concrete.length > 0) result.nullable = true;
      if (concrete.length === 0) {
        if (result.type === undefined) result.type = 'NULL';
      } else if (concrete.length === 1) {
        mergeBranch(result, concrete[0]);
      } else {
        result.anyOf = concrete;
      }
    }

    for (const k of Object.keys(result)) {
      if (result[k] === null || result[k] === undefined) delete result[k];
    }

    if (refTarget && remaining > 0) {
      mergeBranch(result, clean(refTarget, depth + 1, branchRefs));
    }

    const allOf = result.allOf;
    delete result.allOf;
    if (Array.isArray(allOf)) {
      for (const opt of allOf) {
        if (remaining <= 0) break;
        if (isPlainObject(opt)) mergeBranch(result, clean(opt, depth + 1, refs));
      }
    }

    return result;
  }

  return filterRequired(clean(root, 0, new Set()));
}
