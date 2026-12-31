export type Constructor<T> = abstract new (...args: any[]) => T;
export type Token<T = unknown> = string | symbol | Constructor<T>;
export type Lifetime = 'singleton' | 'transient' | 'scoped';
export type Factory<T> = (container: Container) => T;

interface Provider<T> {
  readonly owner: Container;
  readonly lifetime: Lifetime;
  readonly factory: Factory<T>;
  resolved: boolean;
  value?: T;
}

export class CircularDependencyError extends Error {
  public constructor(chain: readonly string[]) {
    super(`Circular dependency detected: ${chain.join(' -> ')}`);
    this.name = 'CircularDependencyError';
  }
}

export class ScopedDependencyError extends Error {
  public constructor(token: Token) {
    super(`A singleton provider cannot depend on scoped provider ${describeToken(token)}`);
    this.name = 'ScopedDependencyError';
  }
}

export class MissingProviderError extends Error {
  public constructor(token: Token) {
    super(`No provider registered for ${describeToken(token)}`);
    this.name = 'MissingProviderError';
  }
}

export class DuplicateProviderError extends Error {
  public constructor(token: Token) {
    super(`A provider is already registered for ${describeToken(token)}`);
    this.name = 'DuplicateProviderError';
  }
}

/**
 * Explicit dependency-injection container. Child scopes inherit registrations,
 * keep their own scoped instances, and share root singletons.
 */
export class Container {
  private readonly providers = new Map<Token, Provider<unknown>>();
  private readonly resolutionStack: { token: Token; lifetime: Lifetime }[] = [];
  private readonly scopedInstances = new Map<Token, unknown>();

  public constructor(private readonly parent?: Container) {}

  public registerValue<T>(token: Token<T>, value: T): this {
    this.assertUnregistered(token);
    this.providers.set(token, {
      owner: this, lifetime: 'singleton', factory: () => value, resolved: true, value,
    });
    return this;
  }

  public registerFactory<T>(
    token: Token<T>,
    factory: Factory<T>,
    options: { lifetime?: Lifetime } = {},
  ): this {
    this.assertUnregistered(token);
    this.providers.set(token, { owner: this, lifetime: options.lifetime ?? 'singleton', factory, resolved: false });
    return this;
  }

  public registerScoped<T>(token: Token<T>, factory: Factory<T>): this {
    return this.registerFactory(token, factory, { lifetime: 'scoped' });
  }

  public has(token: Token): boolean {
    return this.providers.has(token) || (this.parent?.has(token) ?? false);
  }

  public get<T>(token: Token<T>): T {
    const provider = this.findProvider(token) as Provider<T> | undefined;
    if (!provider) throw new MissingProviderError(token);

    if (provider.lifetime === 'singleton' && provider.resolved) return provider.value as T;
    if (provider.lifetime === 'scoped' && this.scopedInstances.has(token)) {
      return this.scopedInstances.get(token) as T;
    }

    // Singletons are always constructed in their registration container, never
    // in the first request scope that happens to resolve them.
    const resolver = provider.lifetime === 'singleton' ? provider.owner : this;
    if (resolver.resolutionStack.some((entry) => entry.token === token)) {
      throw new CircularDependencyError([...resolver.resolutionStack.map((entry) => entry.token), token].map(describeToken));
    }
    if (provider.lifetime === 'scoped' && resolver.resolutionStack.some((entry) => entry.lifetime === 'singleton')) {
      throw new ScopedDependencyError(token);
    }

    resolver.resolutionStack.push({ token, lifetime: provider.lifetime });
    try {
      const value = provider.factory(resolver);
      if (provider.lifetime === 'singleton') {
        provider.value = value;
        provider.resolved = true;
      } else if (provider.lifetime === 'scoped') {
        resolver.scopedInstances.set(token, value);
      }
      return value;
    } finally {
      resolver.resolutionStack.pop();
    }
  }

  public createScope(): Container {
    return new Container(this);
  }

  /** Removes scoped instances. Intended to run at the end of a request. */
  public clearScope(): void {
    this.scopedInstances.clear();
    this.resolutionStack.length = 0;
  }

  public clear(): void {
    this.providers.clear();
    this.scopedInstances.clear();
    this.resolutionStack.length = 0;
  }

  private findProvider(token: Token): Provider<unknown> | undefined {
    return this.providers.get(token) ?? this.parent?.findProvider(token);
  }

  private assertUnregistered(token: Token): void {
    if (this.providers.has(token)) throw new DuplicateProviderError(token);
  }
}

export function createToken<T>(description: string): Token<T> {
  return Symbol(description);
}

function describeToken(token: Token): string {
  if (typeof token === 'string') return token;
  if (typeof token === 'symbol') return token.description ?? token.toString();
  return token.name || '[anonymous constructor]';
}
