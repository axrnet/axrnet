export interface ValidationIssue {
  readonly path: readonly (string | number)[];
  readonly code: string;
  readonly message: string;
}
export interface SafeParseSuccess<T> { readonly success: true; readonly data: T; }
export interface SafeParseFailure { readonly success: false; readonly error: { readonly issues: readonly ValidationIssue[] }; }
export interface SchemaLike<T> {
  parse(input: unknown): T;
  safeParse?(input: unknown): SafeParseSuccess<T> | SafeParseFailure;
}
export class ValidationError extends Error {
  public readonly issues: readonly ValidationIssue[];
  public constructor(issues: readonly ValidationIssue[]) {
    super('Input validation failed');
    this.name = 'ValidationError';
    this.issues = issues;
  }
}

/** Structural adapter: Zod, Valibot, ArkType or a custom schema can implement this contract. */
export function validate<T>(schema: SchemaLike<T>, input: unknown): T {
  if (schema.safeParse) {
    const result = schema.safeParse(input);
    if (result.success) return result.data;
    throw new ValidationError(result.error.issues);
  }
  try { return schema.parse(input); }
  catch (error) {
    if (error instanceof ValidationError) throw error;
    const issues = isIssueArray((error as { issues?: unknown })?.issues) ? (error as { issues: ValidationIssue[] }).issues : [{ path: [], code: 'invalid_input', message: error instanceof Error ? error.message : 'Invalid input' }];
    throw new ValidationError(issues);
  }
}

export function formatValidationIssues(issues: readonly ValidationIssue[]): readonly { path: string; code: string; message: string }[] {
  return issues.map((issue) => ({ path: issue.path.map(String).join('.'), code: issue.code, message: issue.message }));
}
function isIssueArray(value: unknown): value is ValidationIssue[] {
  return Array.isArray(value) && value.every((item) => item && typeof item === 'object' && 'message' in item);
}
