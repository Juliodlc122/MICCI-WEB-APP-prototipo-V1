// =============================================================================
// server/audit.ts — Registro estructurado de auditoría administrativa
// Nunca almacena contraseñas, tokens, secretos MFA ni datos bancarios.
// =============================================================================

import crypto from 'node:crypto';
import type { Request } from 'express';

export interface AuditEntry {
  id: string;
  timestamp: string;
  actorId: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  resource: string;
  outcome: 'success' | 'failure' | 'denied';
  requestId: string;
  ipSummary: string;
  details?: Record<string, string | number | boolean>;
}

export interface AuditStore {
  appendAuditLog(entry: AuditEntry): Promise<void>;
}

function summarizeIp(req?: Request): string {
  if (!req) return 'system';
  const raw =
    (typeof req.headers['x-forwarded-for'] === 'string'
      ? req.headers['x-forwarded-for'].split(',')[0].trim()
      : req.ip) || 'unknown';
  // Hash corto para correlación sin exponer IP completa en claro en logs exportados
  return `ip:${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12)}`;
}

export async function recordAudit(
  store: AuditStore,
  params: {
    req?: Request;
    actor?: { id?: string; email?: string; role?: string };
    action: string;
    resource: string;
    outcome: 'success' | 'failure' | 'denied';
    details?: Record<string, string | number | boolean>;
  },
): Promise<void> {
  const reqId =
    (params.req && (params.req as Request & { requestId?: string }).requestId) ||
    crypto.randomUUID();

  const entry: AuditEntry = {
    id: `aud-${crypto.randomBytes(6).toString('hex')}`,
    timestamp: new Date().toISOString(),
    actorId: params.actor?.id || 'anonymous',
    actorEmail: params.actor?.email || 'anonymous',
    actorRole: params.actor?.role || 'public',
    action: params.action,
    resource: params.resource,
    outcome: params.outcome,
    requestId: reqId,
    ipSummary: summarizeIp(params.req),
    details: params.details,
  };

  try {
    await store.appendAuditLog(entry);
  } catch (err) {
    console.error('[AUDIT_ERROR]', {
      action: entry.action,
      requestId: entry.requestId,
      message: err instanceof Error ? err.message : 'unknown',
    });
  }
}
