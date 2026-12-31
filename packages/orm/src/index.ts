import { query, type SqlExecutor, type QueryResult } from '@axrnet/database';

export type ModelKey<T> = Extract<keyof T, string>;
export type RelationKind = 'belongsTo' | 'hasOne' | 'hasMany' | 'belongsToMany';

export interface ModelRelation {
  readonly kind: RelationKind;
  readonly model: ModelDefinition<Record<string, unknown>>;
  /** Field on the current model for belongsTo, or current model key for hasOne/hasMany. */
  readonly localKey: string;
  /** Field on the related model for belongsTo, or related model key for hasOne/hasMany. */
  readonly foreignKey: string;
  /** Required for belongsToMany relations. */
  readonly pivotTable?: string;
  readonly localPivotKey?: string;
  readonly foreignPivotKey?: string;
}

export interface ModelLifecycle<T extends Record<string, unknown>> {
  beforeCreate?(values: Partial<T>): Partial<T> | void | Promise<Partial<T> | void>;
  afterCreate?(record: T): void | Promise<void>;
  beforeUpdate?(id: unknown, values: Partial<T>): Partial<T> | void | Promise<Partial<T> | void>;
  afterUpdate?(record: T): void | Promise<void>;
  beforeDelete?(id: unknown, existing: T | undefined): void | Promise<void>;
  afterDelete?(record: T): void | Promise<void>;
}

export interface ModelDefinition<T extends Record<string, unknown>> {
  readonly table: string;
  readonly primaryKey: ModelKey<T>;
  readonly relations?: Readonly<Record<string, ModelRelation>>;
  readonly hooks?: ModelLifecycle<T>;
}

/** Repository CRUD with optional model lifecycle hooks and explicit eager relation loading. */
export class Repository<T extends Record<string, unknown>> {
  public constructor(private readonly database: SqlExecutor, private readonly model: ModelDefinition<T>) {}

  public async findById(id: unknown): Promise<T | undefined> {
    const result = await query.selectFrom(this.model.table)
      .where(this.model.primaryKey, id)
      .limit(1)
      .execute<T>(this.database);
    return result.rows[0];
  }

  public async findMany(
    filters: Partial<T> = {},
    options: { limit?: number; offset?: number; orderBy?: ModelKey<T>; direction?: 'ASC' | 'DESC' } = {},
  ): Promise<readonly T[]> {
    let builder = query.selectFrom(this.model.table);
    for (const [key, value] of Object.entries(filters)) builder = builder.where(key, value);
    if (options.orderBy) builder = builder.orderBy(options.orderBy, options.direction ?? 'ASC');
    if (options.limit !== undefined) builder = builder.limit(options.limit);
    if (options.offset !== undefined) builder = builder.offset(options.offset);
    const result: QueryResult<T> = await builder.execute<T>(this.database);
    return result.rows;
  }

  public async findManyWithRelations(
    filters: Partial<T> = {},
    relations: readonly string[],
    options: { limit?: number; offset?: number; orderBy?: ModelKey<T>; direction?: 'ASC' | 'DESC' } = {},
  ): Promise<readonly (T & Record<string, unknown>)[]> {
    const records = await this.findMany(filters, options);
    return this.loadRelations(records, relations);
  }

  public async loadRelations<R extends T>(records: readonly R[], relationNames: readonly string[]): Promise<readonly (R & Record<string, unknown>)[]> {
    const output = records.map((record) => ({ ...record })) as (R & Record<string, unknown>)[];
    if (output.length === 0 || relationNames.length === 0) return output;
    const definitions = this.model.relations ?? {};
    for (const name of relationNames) {
      const relation = definitions[name];
      if (!relation) throw new Error(`Unknown relation "${name}" on model table "${this.model.table}"`);
      const related = relation.model;
      if (relation.kind === 'belongsTo') {
        const ids = uniqueValues(output.map((record) => record[relation.localKey]).filter(isPresent));
        const rows = ids.length
          ? (await query.selectFrom(related.table).whereIn(related.primaryKey, ids).execute<Record<string, unknown>>(this.database)).rows
          : [];
        const indexed = new Map(rows.map((row) => [String(row[related.primaryKey]), row]));
        for (const record of output) { const mutable = record as Record<string, unknown>; mutable[name] = isPresent(mutable[relation.localKey]) ? indexed.get(String(mutable[relation.localKey])) : undefined; }
      } else if (relation.kind === 'belongsToMany') {
        if (!relation.pivotTable || !relation.localPivotKey || !relation.foreignPivotKey) throw new TypeError(`belongsToMany relation "${name}" requires pivotTable, localPivotKey and foreignPivotKey`);
        const ids = uniqueValues(output.map((record) => record[relation.localKey]).filter(isPresent));
        const pivotRows = ids.length
          ? (await query.selectFrom(relation.pivotTable).select(relation.localPivotKey, relation.foreignPivotKey).whereIn(relation.localPivotKey, ids).execute<Record<string, unknown>>(this.database)).rows
          : [];
        const pivotGroups = new Map<string, unknown[]>();
        const targetIds: unknown[] = [];
        for (const pivot of pivotRows) {
          const owner = String(pivot[relation.localPivotKey]);
          const targetId = pivot[relation.foreignPivotKey];
          if (!isPresent(targetId)) continue;
          const bucket = pivotGroups.get(owner) ?? [];
          bucket.push(targetId);
          pivotGroups.set(owner, bucket);
          targetIds.push(targetId);
        }
        const uniqueTargetIds = uniqueValues(targetIds);
        const targetRows = uniqueTargetIds.length
          ? (await query.selectFrom(related.table).whereIn(related.primaryKey, uniqueTargetIds).execute<Record<string, unknown>>(this.database)).rows
          : [];
        const targetMap = new Map(targetRows.map((row) => [String(row[related.primaryKey]), row]));
        for (const record of output) {
          const mutable = record as Record<string, unknown>;
          const owner = String(mutable[relation.localKey]);
          mutable[name] = (pivotGroups.get(owner) ?? []).map((id) => targetMap.get(String(id))).filter(isPresent);
        }
      } else {
        const ids = uniqueValues(output.map((record) => record[relation.localKey]).filter(isPresent));
        const rows = ids.length
          ? (await query.selectFrom(related.table).whereIn(relation.foreignKey, ids).execute<Record<string, unknown>>(this.database)).rows
          : [];
        const grouped = new Map<string, Record<string, unknown>[]>();
        for (const row of rows) {
          const key = String(row[relation.foreignKey]);
          const bucket = grouped.get(key) ?? [];
          bucket.push(row);
          grouped.set(key, bucket);
        }
        for (const record of output) {
          const mutable = record as Record<string, unknown>;
          const matches = isPresent(mutable[relation.localKey]) ? grouped.get(String(mutable[relation.localKey])) ?? [] : [];
          mutable[name] = relation.kind === 'hasOne' ? matches[0] : matches;
        }
      }
    }
    return output;
  }

  public async create(values: Partial<T>): Promise<T> {
    const transformed = await this.model.hooks?.beforeCreate?.({ ...values });
    const input = (transformed ?? values) as Partial<T>;
    const result = await query.insertInto(this.model.table, input as Record<string, unknown>).execute<T>(this.database);
    let created = result.rows[0];
    if (!created) {
      const suppliedId = input[this.model.primaryKey];
      const generatedId = suppliedId ?? result.insertId;
      if (generatedId !== undefined) {
        const found = await this.findById(generatedId);
        if (found) created = found;
      }
    }
    if (!created) throw new Error(`Insert into ${this.model.table} succeeded but the created row could not be read. Supply the primary key or use a database-generated key supported by the driver.`);
    await this.model.hooks?.afterCreate?.(created);
    return created;
  }

  public async updateById(id: unknown, values: Partial<T>): Promise<T | undefined> {
    const transformed = await this.model.hooks?.beforeUpdate?.(id, { ...values });
    const safeValues = { ...(transformed ?? values) } as Record<string, unknown>;
    delete safeValues[this.model.primaryKey];
    if (Object.keys(safeValues).length === 0) return this.findById(id);
    const result = await query.updateTable(this.model.table, safeValues)
      .where(this.model.primaryKey, id)
      .execute<T>(this.database);
    const updated = result.rows[0] ?? await this.findById(id);
    if (updated) await this.model.hooks?.afterUpdate?.(updated);
    return updated;
  }

  public async deleteById(id: unknown): Promise<T | undefined> {
    const existing = await this.findById(id);
    await this.model.hooks?.beforeDelete?.(id, existing);
    if (!existing) return undefined;
    const result = await query.deleteFrom(this.model.table).where(this.model.primaryKey, id).execute<T>(this.database);
    if (result.rowCount === 0) return undefined;
    await this.model.hooks?.afterDelete?.(existing);
    return existing;
  }
}

function uniqueValues(values: readonly unknown[]): unknown[] {
  const map = new Map<string, unknown>();
  for (const value of values) map.set(`${typeof value}:${String(value)}`, value);
  return [...map.values()];
}
function isPresent(value: unknown): boolean { return value !== undefined && value !== null; }
