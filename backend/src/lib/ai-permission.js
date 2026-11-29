import { supabase } from '../config.js';

export const AI_PERMISSION_VERSION = 'anthropic-2026-11-29';
export const AI_PERMISSION_PROVIDER = 'Anthropic';
export const AI_PERMISSION_MESSAGE = 'AI features need your permission to share data with Anthropic. Open Settings → AI and choose Allow AI, or sign in at https://florrie.ai/settings?section=ai.';
export class AiPermissionError extends Error {
  constructor(code = 'AI_PERMISSION_REQUIRED') {
    super(code === 'AI_PERMISSION_UNAVAILABLE'
      ? 'Could not check AI permission. Please try again. Your diary and client records are still available.'
      : AI_PERMISSION_MESSAGE);
    this.code = code;
    this.status = code === 'AI_PERMISSION_UNAVAILABLE' ? 503 : 403;
  }
}
export async function readAiPermission(beauticianId, db = supabase) {
  if (!beauticianId) throw new AiPermissionError();
  let result;
  try { result = await db.from('ai_data_permissions')
    .select('granted, version, provider, decided_at, source')
    .eq('beautician_id', beauticianId).maybeSingle().abortSignal(AbortSignal.timeout(5000));
  } catch { throw new AiPermissionError('AI_PERMISSION_UNAVAILABLE'); }
  const { data, error } = result || {};
  if (error) throw new AiPermissionError('AI_PERMISSION_UNAVAILABLE');
  return { granted: data?.granted === true && data.version === AI_PERMISSION_VERSION
    && data.provider === AI_PERMISSION_PROVIDER,
    version: AI_PERMISSION_VERSION, provider: AI_PERMISSION_PROVIDER,
    decided: data?.version === AI_PERMISSION_VERSION && data?.provider === AI_PERMISSION_PROVIDER,
    decided_at: data?.decided_at || null, source: data?.source || null };
}
export async function assertAiPermission(beauticianId, db = supabase) {
  const permission = await readAiPermission(beauticianId, db);
  if (!permission.granted) throw new AiPermissionError();
  return permission;
}
export function sendAiPermissionError(res, error) {
  if (!['AI_PERMISSION_REQUIRED', 'AI_PERMISSION_UNAVAILABLE'].includes(error?.code)) return false;
  res.status(error.status || 403).json({ error: error.message, code: error.code,
    settings_path: '/settings?section=ai', settings_url: 'https://florrie.ai/settings?section=ai' });
  return true;
}
export async function requireAiPermission(req, res, next) {
  try { await assertAiPermission(req.beautician?.id); next(); }
  catch (error) { if (!sendAiPermissionError(res, error)) res.status(503).json({ error: 'Could not check AI permission. Please try again.' }); }
}

export const isAiPermissionError = error => ['AI_PERMISSION_REQUIRED', 'AI_PERMISSION_UNAVAILABLE'].includes(error?.code);
