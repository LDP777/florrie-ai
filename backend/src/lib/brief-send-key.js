import { createHash } from 'node:crypto';
export const keyFor = (...values) => {
  const h = createHash('sha256')
    .update(JSON.stringify(['brief/v1', ...values]))
    .digest('hex');
  return [h.slice(0, 8), h.slice(8, 12), '5' + h.slice(13, 16), 'a' + h.slice(17, 20), h.slice(20, 32)].join(
    '-',
  );
};
