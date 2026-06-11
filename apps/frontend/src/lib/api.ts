/**
 * Typed API client for all backend requests.
 * All authenticated requests automatically attach the JWT Bearer token.
 * Requirement 5.3: System SHALL validate the JWT on every request.
 */

const API_BASE = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:4000/api/v1';

function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem('voting_token') || localStorage.getItem('voting_verification_token');
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  body?: unknown;
  headers?: Record<string, string>;
  requireAuth?: boolean;
};

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, headers = {}, requireAuth = true } = options;

  const requestHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...headers,
  };

  if (requireAuth) {
    const token = getToken();
    if (token) {
      requestHeaders['Authorization'] = `Bearer ${token}`;
    }
  }

  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: requestHeaders,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  if (!response.ok) {
    const errorData = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    throw new ApiClientError(
      (errorData['error'] as string | undefined) ?? response.statusText,
      (errorData['code'] as string | undefined) ?? 'UNKNOWN_ERROR',
      response.status,
      errorData['retry_after'] as number | undefined,
      errorData,
    );
  }

  return response.json() as Promise<T>;
}

export class ApiClientError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly retryAfter: number | undefined;
  public readonly data: Record<string, unknown>;

  constructor(
    message: string,
    code: string,
    statusCode: number,
    retryAfter?: number,
    data: Record<string, unknown> = {},
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    this.retryAfter = retryAfter !== undefined ? retryAfter : undefined;
    this.data = data;
    Object.setPrototypeOf(this, ApiClientError.prototype);
  }
}
