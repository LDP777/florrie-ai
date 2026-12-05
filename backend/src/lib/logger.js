import pino from 'pino';

const isProd = process.env.NODE_ENV === 'production';

// Structured payloads are scrubbed before formatting and at the serializer
// boundary (including child bindings). Callers must still use static log
// messages: a secret interpolated into an arbitrary string has no field name.
const REDACTED = '[redacted]';
const sensitiveFields = [
  'phone', 'email', 'name', 'first_name', 'last_name', 'client_name',
  'from', 'to', 'recipient', 'password', 'new_password', 'password_hash',
  'token', 'code', 'pin', 'otp', 'access_token', 'refresh_token', 'id_token',
  'status_token', 'x-deletion-token', 'authorization_code', 'identity_token', 'nonce', 'token_encrypted', 'private_key',
  'authorization', 'cookie', 'set-cookie', 'client_secret', 'api_key',
  'service_role_key', 'signing_secret', 'encryption_key',
  'body', 'rawBody', 'message_content', 'consultation_answers', 'signature_data',
  'input', 'inputs', 'args', 'arguments', 'search', 'search_term', 'search_query',
  'query', 'query_string', 'text', 'transcript', 'prompt', 'prompts', 'message',
  'messages', 'content', 'payload', 'data', 'audio', 'audio_base64', 'answers',
  'headers', 'cookies', 'details', 'detail', 'hint', 'summary', 'stack',
];
const keyName = key => typeof key === 'string' ? key.replace(/[^a-z0-9]/gi, '').toLowerCase() : '';
const privateNames = new Set([...sensitiveFields, 'msg'].map(keyName));
const rootFields = [...new Set(sensitiveFields.flatMap(field => [field, field.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())]))];
const machineCode = value => typeof value === 'string' && /^[a-z0-9_:-]{1,80}$/i.test(value);
const errorTypes = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'AggregateError', 'AbortError', 'TimeoutError', 'APIError', 'AuthenticationError', 'RateLimitError', 'BadRequestError', 'NotFoundError', 'PermissionDeniedError', 'InternalServerError', 'APIConnectionError', 'APIConnectionTimeoutError']);

function errorDiagnostics(error) {
  if (!error || typeof error !== 'object') return REDACTED;
  const type = error.name || error.type;
  const clean = { type: errorTypes.has(type) ? type : 'Error' };
  const code = error.errorCode ?? error.code;
  if (machineCode(code) || Number.isFinite(code)) clean.errorCode = code;
  for (const key of ['status', 'statusCode']) if (Number.isFinite(error[key])) clean[key] = error[key];
  // Keep code locations, not the stack's echoed error text, causes, URLs or
  // user's home directory. Provider response objects are deliberately omitted.
  const frames = Array.isArray(error.frames) ? error.frames : String(error.stack || '').split('\n').slice(1, 21).flatMap(line => {
    const match = /^\s*at (?:(?:new )?([\w.$<>]+) \()?[^\n]*\/([a-zA-Z0-9_.-]+\.(?:[cm]?js|jsx|ts|tsx)):(\d+):(\d+)\)?$/.exec(line);
    return match ? [{ ...(match[1] ? { function: match[1] } : {}), file: match[2], line: Number(match[3]), column: Number(match[4]) }] : [];
  });
  clean.frames = frames.slice(0, 20).filter(frame => /^[a-zA-Z0-9_.-]+\.(?:[cm]?js|jsx|ts|tsx)$/.test(frame?.file) && Number.isInteger(frame.line) && Number.isInteger(frame.column))
    .map(frame => ({ file: frame.file, line: frame.line, column: frame.column, ...(/^[\w.$<>]+$/.test(frame.function) ? { function: frame.function } : {}) }));
  return clean;
}

function scrub(value, key = '', seen = new WeakSet(), depth = 0) {
  const name = keyName(key);
  if (privateNames.has(name)) return REDACTED;
  if (value instanceof Error || name === 'err' || name === 'error') return errorDiagnostics(value);
  if (['reason', 'errormessage', 'gcalerror'].includes(name) && typeof value === 'string' && !machineCode(value)) return REDACTED;
  if (value == null || typeof value !== 'object') return typeof value === 'function' ? REDACTED : value;
  if (depth >= 12 || seen.has(value)) return REDACTED;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : REDACTED;
  if (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return REDACTED;
  if (Object.hasOwn(value, 'toJSON')) return REDACTED;
  seen.add(value);
  const result = Array.isArray(value)
    ? value.slice(0, 100).map(item => scrub(item, '', seen, depth + 1))
    : Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(value)).slice(0, 100)
      .filter(([, descriptor]) => descriptor.enumerable)
      .map(([field, descriptor]) => [field, Object.hasOwn(descriptor, 'value') ? scrub(descriptor.value, field, seen, depth + 1) : REDACTED]));
  seen.delete(value);
  return result;
}

export function createLogger({ level = process.env.LOG_LEVEL || (isProd ? 'info' : 'debug'), pretty = !isProd } = {}, destination) {
  return pino({
    level,
    serializers: { err: value => scrub(value, 'err'), error: value => scrub(value, 'error') },
    redact: { paths: [...rootFields.map(field => `[${JSON.stringify(field)}]`), '*'], censor: (value, path) => scrub(value, path?.[0]) },
    hooks: { logMethod(args, method) {
      const cleaned = args.map(value => scrub(value));
      if (args[0] instanceof Error) cleaned[0] = { err: errorDiagnostics(args[0]) };
      if (args.length === 1 && (args[0] instanceof Error || args[0]?.err || args[0]?.error)) cleaned.push('Operation failed');
      method.apply(this, cleaned);
    } },
    ...(pretty ? { transport: { target: 'pino-pretty', options: { colorize: true } } } : {}),
  }, destination);
}

const logger = createLogger();

export default logger;
