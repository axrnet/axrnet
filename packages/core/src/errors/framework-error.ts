export class FrameworkError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly expose: boolean;

  public constructor(
    message: string,
    options: {
      statusCode?: number;
      code?: string;
      expose?: boolean;
      cause?: unknown;
    } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = new.target.name;
    this.statusCode = options.statusCode ?? 500;
    this.code = options.code ?? 'INTERNAL_ERROR';
    this.expose = options.expose ?? this.statusCode < 500;
  }
}

export class NotFoundError extends FrameworkError {
  public constructor(message = 'Resource not found') {
    super(message, { statusCode: 404, code: 'NOT_FOUND', expose: true });
  }
}

export class MethodNotAllowedError extends FrameworkError {
  public readonly allowedMethods: readonly string[];

  public constructor(allowedMethods: readonly string[]) {
    super('Method not allowed', {
      statusCode: 405,
      code: 'METHOD_NOT_ALLOWED',
      expose: true,
    });
    this.allowedMethods = allowedMethods;
  }
}

export class DuplicateRouteError extends FrameworkError {
  public constructor(method: string, path: string) {
    super(`Route already registered: ${method} ${path}`, {
      statusCode: 500,
      code: 'DUPLICATE_ROUTE',
      expose: true,
    });
  }
}

export class PluginError extends FrameworkError {
  public constructor(message: string, cause?: unknown) {
    super(message, {
      statusCode: 500,
      code: 'PLUGIN_ERROR',
      expose: true,
      cause,
    });
  }
}
