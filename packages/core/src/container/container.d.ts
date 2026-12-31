export type Constructor<T> = abstract new (...args: any[]) => T;
export type Token<T = unknown> = string | symbol | Constructor<T>;
export type Lifetime = 'singleton' | 'transient' | 'scoped';
export type Factory<T> = (container: Container) => T;
export declare class CircularDependencyError extends Error {
    constructor(chain: readonly string[]);
}
export declare class MissingProviderError extends Error {
    constructor(token: Token);
}
export declare class DuplicateProviderError extends Error {
    constructor(token: Token);
}
/**
 * Explicit dependency-injection container. Child scopes inherit registrations,
 * keep their own scoped instances, and share root singletons.
 */
export declare class Container {
    private readonly parent?;
    private readonly providers;
    private readonly resolutionStack;
    private readonly scopedInstances;
    constructor(parent?: Container | undefined);
    registerValue<T>(token: Token<T>, value: T): this;
    registerFactory<T>(token: Token<T>, factory: Factory<T>, options?: {
        lifetime?: Lifetime;
    }): this;
    registerScoped<T>(token: Token<T>, factory: Factory<T>): this;
    has(token: Token): boolean;
    get<T>(token: Token<T>): T;
    createScope(): Container;
    /** Removes scoped instances. Intended to run at the end of a request. */
    clearScope(): void;
    clear(): void;
    private findProvider;
    private assertUnregistered;
}
export declare function createToken<T>(description: string): Token<T>;
//# sourceMappingURL=container.d.ts.map