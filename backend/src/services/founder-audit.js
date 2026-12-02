import { supabase } from '../config.js';

export const FOUNDER_ENDPOINT_ACTIONS = Object.freeze({ access: 'read', dashboard: 'read', accounts: 'read', account: 'read', accounts_export: 'export', waitlist: 'read', waitlist_export: 'export' });
export const isFounderUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export function createFounderAudit({ db = supabase } = {}) {
  return async function authorizeFounderAccess({ authUserId, sessionId, action, endpoint, subjectId = null }) {
    if (!isFounderUuid(authUserId) || !isFounderUuid(sessionId) || FOUNDER_ENDPOINT_ACTIONS[endpoint] !== action
      || (endpoint === 'account' ? !isFounderUuid(subjectId) : subjectId !== null)) throw new Error('Invalid founder access context');
    const { data, error } = await db.rpc('authorize_founder_access', {
      p_auth_user_id: authUserId, p_session_id: sessionId, p_action: action, p_endpoint: endpoint, p_subject_id: subjectId,
    });
    if (error) throw new Error('Founder access audit unavailable');
    if (!data || !['authorized', 'invalid_session', 'forbidden'].includes(data.status)
      || (data.status === 'authorized' && !isFounderUuid(data.audit_id))) throw new Error('Founder access audit unconfirmed');
    return data.status;
  };
}

export async function pruneFounderAccessEvents({ db = supabase } = {}) {
  const { data, error } = await db.rpc('purge_founder_access_events');
  if (error || !Number.isSafeInteger(data) || data < 0) throw new Error('Founder audit retention could not be confirmed');
  return { deleted: data };
}
