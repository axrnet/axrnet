export class CircularDependencyError extends Error {
    constructor(chain) {
        super(`Circular dependency detected: ${chain.join(' -> ')}`);
        this.name = 'CircularDependencyError';
    }
}
export class MissingProviderError extends Error {
    constructor(token) {
        super(`No provider registered for ${describeToken(token)}`);
        this.name = 'MissingProviderError';
    }
}
export class DuplicateProviderError extends Error {
    constructor(token) {
        super(`A provider is already registered for ${describeToken(token)}`);
        this.name = 'DuplicateProviderError';
    }
}
/**
 * Explicit dependency-injection container. Child scopes inherit registrations,
 * keep their own scoped instances, and share root singletons.
 */
export class Container {
    parent;
    providers = new Map();
    resolutionStack = [];
    scopedInstances = new Map();
    constructor(parent) {
        this.parent = parent;
    }
    registerValue(token, value) {
        this.assertUnregistered(token);
        this.providers.set(token, {
            lifetime: 'singleton', factory: () => value, resolved: true, value,
        });
        return this;
    }
    registerFactory(token, factory, options = {}) {
        this.assertUnregistered(token);
        this.providers.set(token, { lifetime: options.lifetime ?? 'singleton', factory, resolved: false });
        return this;
    }
    registerScoped(token, factory) {
        return this.registerFactory(token, factory, { lifetime: 'scoped' });
    }
    has(token) {
        return this.providers.has(token) || (this.parent?.has(token) ?? false);
    }
    get(token) {
        const provider = this.findProvider(token);
        if (!provider)
            throw new MissingProviderError(token);
        if (provider.lifetime === 'singleton' && provider.resolved)
            return provider.value;
        if (provider.lifetime === 'scoped' && this.scopedInstances.has(token)) {
            return this.scopedInstances.get(token);
        }
        if (this.resolutionStack.includes(token)) {
            throw new CircularDependencyError([...this.resolutionStack, token].map(describeToken));
        }
        this.resolutionStack.push(token);
        try {
            const value = provider.factory(this);
            if (provider.lifetime === 'singleton') {
                provider.value = value;
                provider.resolved = true;
            }
            else if (provider.lifetime === 'scoped') {
                this.scopedInstances.set(token, value);
            }
            return value;
        }
        finally {
            this.resolutionStack.pop();
        }
    }
    createScope() {
        return new Container(this);
    }
    /** Removes scoped instances. Intended to run at the end of a request. */
    clearScope() {
        this.scopedInstances.clear();
        this.resolutionStack.length = 0;
    }
    clear() {
        this.providers.clear();
        this.scopedInstances.clear();
        this.resolutionStack.length = 0;
    }
    findProvider(token) {
        return this.providers.get(token) ?? this.parent?.findProvider(token);
    }
    assertUnregistered(token) {
        if (this.providers.has(token))
            throw new DuplicateProviderError(token);
    }
}
export function createToken(description) {
    return Symbol(description);
}
function describeToken(token) {
    if (typeof token === 'string')
        return token;
    if (typeof token === 'symbol')
        return token.description ?? token.toString();
    return token.name || '[anonymous constructor]';
}
//# sourceMappingURL=container.js.map