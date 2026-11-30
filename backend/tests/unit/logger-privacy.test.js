import { beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ lines: [], responses: [], execute: vi.fn() }));
vi.mock('../../src/lib/logger.js', async original => {
  const actual = await original();
  return { ...actual, default: actual.createLogger({ level: 'debug', pretty: false }, { write: line => state.lines.push(JSON.parse(line)) }) };
});
vi.mock('../../src/lib/ai-client.js', () => ({ default: class { constructor() { this.messages = { create: async () => state.responses.shift() }; } } }));
vi.mock('../../src/services/voice-tools.js', () => ({ TOOL_DEFINITIONS: [], executeTool: state.execute, findClient: vi.fn() }));
const { createLogger } = await import('../../src/lib/logger.js');
const { processVoiceCommand } = await import('../../src/services/voice-orchestrator.js');
const PRIVATE = 'Fictional private treatment answer from Morgan Example';
const EMAIL = 'fictional.client@example.invalid';
const SECRET = 'fictional_bearer_secret';
function capture() {
  const lines = [];
  return { logger: createLogger({ level: 'debug', pretty: false }, { write: line => lines.push(JSON.parse(line)) }), lines };
}
function hasNoPrivateData(lines) {
  for (const value of [PRIVATE, EMAIL, SECRET]) expect(JSON.stringify(lines)).not.toContain(value);
}
beforeEach(() => { state.lines = []; state.responses = []; state.execute.mockReset().mockResolvedValue({ result: 'One matching client', data: {} }); });

it('scrubs actual Pino output at the root and through deeply nested arrays without mutating inputs', () => {
  const { logger, lines } = capture();
  const nested = { wrapper: { events: [{ wrapper: { more: { input: { search: EMAIL, text: PRIVATE } } } }] } };
  const record = { input: PRIVATE, search: EMAIL, searchQuery: PRIVATE, query: EMAIL, text: PRIVATE,
    payload: { secret: SECRET }, transcript: PRIVATE, audio_base64: SECRET, clientName: PRIVATE,
    phone: SECRET, message: PRIVATE, nested, toolName: 'get_client_info', count: 3, inputTokens: 123, status: 200 };
  logger.info(record, 'Lookup finished');
  hasNoPrivateData(lines);
  expect(lines[0]).toMatchObject({ msg: 'Lookup finished', toolName: 'get_client_info', count: 3, inputTokens: 123, status: 200 });
  expect(record.input).toBe(PRIVATE); expect(nested.wrapper.events[0].wrapper.more.input.search).toBe(EMAIL);
});
it('also scrubs child bindings and object interpolation', () => {
  const { logger, lines } = capture();
  const child = logger.child({ input: PRIVATE, context: { deep: { many: [{ query: EMAIL, payload: SECRET }] } }, job: 'rehearsal' });
  child.info({ count: 2 }, 'Child worker finished');
  logger.info('Lookup metadata %o', { input: PRIVATE, wrapper: { text: EMAIL }, count: 1 });
  hasNoPrivateData(lines); expect(lines[0]).toMatchObject({ job: 'rehearsal', count: 2 });
});
it('redacts Apple one-time codes, identity tokens, nonces, encrypted recovery and signing keys in actual output', () => {
  const { logger, lines } = capture();
  logger.info({ authorizationCode: SECRET, identityToken: SECRET, nonce: SECRET, token_encrypted: SECRET,
    privateKey: SECRET, nested: { authorization_code: SECRET, identity_token: SECRET, tokenEncrypted: SECRET }, status: 503 }, 'Apple cleanup remains pending');
  logger.child({ authorizationCode: SECRET, identityToken: SECRET, nonce: SECRET }).warn({ count: 1 }, 'Apple cleanup remains pending');
  hasNoPrivateData(lines); expect(lines[0].status).toBe(503); expect(lines[1].count).toBe(1);
});
it('keeps error type/code/status and code locations without provider text, query values or causes', () => {
  const { logger, lines } = capture();
  const error = new TypeError(`Rejected ${PRIVATE}`, { cause: new Error(EMAIL) });
  Object.assign(error, { code: 'RATE_LIMITED', status: 429, request: { input: SECRET } });
  error.stack = `TypeError: ${PRIVATE}\n    at executeTool (file:///app/src/services/voice-tools.js:497:11)\n    at ${EMAIL} (https://example.invalid/private/${SECRET}:1:1)`;
  logger.error({ err: error, toolName: 'get_client_info' }, 'Tool execution failed');
  logger.error(error);
  logger.error({ err: { code: '23505', message: EMAIL, details: PRIVATE, hint: SECRET }, count: 1 }, 'Database write failed');
  hasNoPrivateData(lines);
  expect(lines[0]).toMatchObject({ toolName: 'get_client_info', msg: 'Tool execution failed', err: {
    type: 'TypeError', errorCode: 'RATE_LIMITED', status: 429,
    frames: [{ file: 'voice-tools.js', function: 'executeTool', line: 497, column: 11 }],
  } });
  expect(lines[1].msg).toBe('Operation failed');
  expect(lines[2]).toMatchObject({ count: 1, err: { errorCode: '23505' } });
});
it('bounds circular/deep payloads and does not invoke custom serialization', () => {
  const { logger, lines } = capture();
  const circular = { count: 1 }; circular.self = circular;
  const custom = { toJSON: () => ({ hidden: PRIVATE }) };
  logger.info({ circular, custom }, 'Bounded context');
  hasNoPrivateData(lines); expect(lines[0].circular.count).toBe(1);
});
it('leaves tool arguments intact for execution and confirmation but excludes them from voice logs', async () => {
  const input = { search: EMAIL, text: PRIVATE };
  state.responses = [{ stop_reason: 'end_turn', content: [
    { type: 'tool_use', id: 'read', name: 'get_client_info', input },
    { type: 'tool_use', id: 'send', name: 'send_message', input: { message: PRIVATE, client_name: EMAIL } },
  ] }];
  const result = await processVoiceCommand({ text: PRIVATE, beautician: { id: 'fictional-salon' }, supabase: {} });
  expect(state.execute).toHaveBeenCalledWith('get_client_info', input, { id: 'fictional-salon' }, {});
  expect(result.proposals[0].input.message).toBe(PRIVATE);
  hasNoPrivateData(state.lines);
  expect(state.lines.filter(line => line.toolName).map(({ toolName, msg }) => ({ toolName, msg }))).toEqual([
    { toolName: 'get_client_info', msg: 'Executing voice tool' },
    { toolName: 'send_message', msg: 'Voice tool held for confirmation' },
  ]);
  expect(state.lines.every(line => !Object.hasOwn(line, 'input'))).toBe(true);
});
