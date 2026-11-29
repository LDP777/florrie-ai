import Anthropic from '@anthropic-ai/sdk';
import { assertAiPermission } from './ai-permission.js';

// The only provider boundary. Every call supplies the owning salon explicitly.
// No positive cache: withdrawal applies to the next request, including a retry.
// SDK retries are disabled because they would bypass a fresh permission check.
export default class PermissionedAnthropic {
  constructor(options = {}) {
    const client = new Anthropic({ ...options, maxRetries: 0 });
    this.messages = {
      create: async (request, { beauticianId, ...requestOptions } = {}) => {
        await assertAiPermission(beauticianId);
        return client.messages.create(request, { ...requestOptions, maxRetries: 0 });
      },
    };
  }
}
