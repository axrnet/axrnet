export type EventListener<T> = (payload: T) => void | Promise<void>;
export type EventMap = object;
export class EventBus<Events extends EventMap = Record<string, unknown>> {
  private readonly listeners = new Map<keyof Events, Set<EventListener<never>>>();
  public on<K extends keyof Events>(name: K, listener: EventListener<Events[K]>): () => void {
    const bucket = this.listeners.get(name) ?? new Set<EventListener<never>>();
    bucket.add(listener as EventListener<never>);
    this.listeners.set(name, bucket);
    return () => this.off(name, listener);
  }
  public once<K extends keyof Events>(name: K, listener: EventListener<Events[K]>): () => void {
    let unsubscribe: () => void = () => {};
    const wrapped: EventListener<Events[K]> = async (payload) => { unsubscribe(); await listener(payload); };
    unsubscribe = this.on(name, wrapped);
    return unsubscribe;
  }
  public off<K extends keyof Events>(name: K, listener: EventListener<Events[K]>): void {
    const bucket = this.listeners.get(name);
    bucket?.delete(listener as EventListener<never>);
    if (bucket?.size === 0) this.listeners.delete(name);
  }
  public async emit<K extends keyof Events>(name: K, payload: Events[K]): Promise<void> {
    const bucket = [...(this.listeners.get(name) ?? [])];
    for (const listener of bucket) await listener(payload as never);
  }
  public listenerCount<K extends keyof Events>(name: K): number { return this.listeners.get(name)?.size ?? 0; }
  public clear(): void { this.listeners.clear(); }
}
