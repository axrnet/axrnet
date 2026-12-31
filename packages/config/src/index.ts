export type ConfigValue = string | number | boolean | null | ConfigValue[] | { [key: string]: ConfigValue };
export type ConfigObject = Record<string, ConfigValue>;

export class ConfigError extends Error {
  public constructor(message: string) { super(message); this.name = 'ConfigError'; }
}

export class ConfigStore<T extends ConfigObject = ConfigObject> {
  public constructor(private readonly values: T) {}

  public get<V = unknown>(path: string, fallback?: V): V {
    const value = path.split('.').reduce<unknown>((current, segment) => {
      if (current === null || typeof current !== 'object') return undefined;
      return (current as Record<string, unknown>)[segment];
    }, this.values);
    return (value === undefined ? fallback : value) as V;
  }

  public require<V = unknown>(path: string): V {
    const value = this.get<V | undefined>(path);
    if (value === undefined || value === null || value === '') throw new ConfigError(`Missing required configuration: ${path}`);
    return value;
  }

  public has(path: string): boolean { return this.get(path) !== undefined; }
  public all(): Readonly<T> { return this.values; }
}

export interface EnvParseOptions {
  readonly override?: boolean;
  readonly expandVariables?: boolean;
}

/** Parse dotenv syntax without mutating process.env. Existing target keys win by default. */
export function parseEnv(source: string, target: Record<string, string | undefined> = {}, options: EnvParseOptions = {}): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) throw new ConfigError(`Invalid environment assignment on line ${index + 1}`);
    const key = match[1]!;
    if (!options.override && target[key] !== undefined) continue;
    let value = match[2] ?? '';
    const quote = value[0];
    if (quote === '"' || quote === "'" || quote === '`') {
      const end = value.lastIndexOf(quote);
      if (end === 0) throw new ConfigError(`Unclosed quote on line ${index + 1}`);
      value = value.slice(1, end);
      if (quote === '"') value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t').replace(/\\"/g, '"');
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    if (options.expandVariables) {
      value = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_whole, braced: string | undefined, plain: string | undefined) => {
        const name = braced ?? plain ?? '';
        return result[name] ?? target[name] ?? '';
      });
    }
    result[key] = value;
  }
  return result;
}

export function createConfig<T extends ConfigObject>(values: T): ConfigStore<T> {
  return new ConfigStore(deepFreeze({ ...values }) as T);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}
