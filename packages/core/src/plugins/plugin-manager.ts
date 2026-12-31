import { PluginError } from '../errors/framework-error.js';
import type { Container } from '../container/container.js';
import type { Router } from '../http/router.js';

export interface PluginContext {
  readonly container: Container;
  /** Plugins may register routes and middleware during their registration lifecycle. */
  readonly router: Router;
}

export interface NovaPlugin {
  readonly name: string;
  readonly version?: string;
  readonly dependencies?: readonly string[];
  register(context: PluginContext): void | Promise<void>;
  onReady?(): void | Promise<void>;
  dispose?(): void | Promise<void>;
}

export class PluginManager {
  private readonly pending = new Map<string, NovaPlugin>();
  private installed: NovaPlugin[] = [];
  private installPromise?: Promise<void>;
  private disposed = false;

  public constructor(private readonly context: PluginContext) {}

  public add(...plugins: NovaPlugin[]): void {
    if (this.installPromise || this.disposed) {
      throw new PluginError('Plugins cannot be added after application initialization has started');
    }

    const incomingNames = new Set<string>();
    for (const plugin of plugins) {
      if (!plugin.name.trim() || plugin.name !== plugin.name.trim()) {
        throw new PluginError('Every plugin must have a non-empty name without surrounding whitespace');
      }
      if (this.pending.has(plugin.name) || incomingNames.has(plugin.name)) {
        throw new PluginError(`Plugin is already registered: ${plugin.name}`);
      }
      incomingNames.add(plugin.name);
    }

    // Validate the entire batch before mutating state.
    for (const plugin of plugins) this.pending.set(plugin.name, plugin);
  }

  public install(): Promise<void> {
    if (this.disposed) return Promise.reject(new PluginError('Plugin manager has been disposed'));
    if (this.installPromise) return this.installPromise;
    this.installPromise = this.installInOrder();
    return this.installPromise;
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const errors: unknown[] = [];

    for (const plugin of [...this.installed].reverse()) {
      try {
        await plugin.dispose?.();
      } catch (error) {
        errors.push(new PluginError(`Failed to dispose plugin "${plugin.name}"`, error));
      }
    }

    this.installed = [];
    if (errors.length > 0) {
      throw new AggregateError(errors, 'One or more AXRNET plugins failed to dispose');
    }
  }

  private async installInOrder(): Promise<void> {
    const ordered = this.sortByDependencies();

    try {
      for (const plugin of ordered) {
        // Track before calling register so partial initialization is rolled back too.
        this.installed.push(plugin);
        await plugin.register(this.context);
      }

      for (const plugin of ordered) {
        await plugin.onReady?.();
      }
    } catch (error) {
      const original = error instanceof Error ? error : new Error(String(error));
      try {
        await this.disposeInstalledAfterFailure();
      } catch (disposeError) {
        throw new AggregateError([original, disposeError], 'Plugin initialization and rollback both failed');
      }
      throw new PluginError('AXRNET plugin initialization failed', original);
    }
  }

  private async disposeInstalledAfterFailure(): Promise<void> {
    const errors: unknown[] = [];
    for (const plugin of [...this.installed].reverse()) {
      try {
        await plugin.dispose?.();
      } catch (error) {
        errors.push(error);
      }
    }
    this.installed = [];
    if (errors.length > 0) throw new AggregateError(errors, 'Plugin rollback failed');
  }

  private sortByDependencies(): NovaPlugin[] {
    const result: NovaPlugin[] = [];
    const temporary = new Set<string>();
    const permanent = new Set<string>();

    const visit = (name: string, chain: string[]): void => {
      if (permanent.has(name)) return;
      if (temporary.has(name)) {
        throw new PluginError(`Circular plugin dependency: ${[...chain, name].join(' -> ')}`);
      }

      const plugin = this.pending.get(name);
      if (!plugin) {
        throw new PluginError(`Missing plugin dependency: ${name}`);
      }

      temporary.add(name);
      for (const dependency of plugin.dependencies ?? []) {
        if (!this.pending.has(dependency)) {
          throw new PluginError(`Plugin "${name}" requires missing plugin "${dependency}"`);
        }
        visit(dependency, [...chain, name]);
      }
      temporary.delete(name);
      permanent.add(name);
      result.push(plugin);
    };

    for (const name of this.pending.keys()) visit(name, []);
    return result;
  }
}
