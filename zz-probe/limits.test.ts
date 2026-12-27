import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';

// Fixed work: about 300 ms and 600 ms on a cloud session.
function work(rounds: number) {
  let h = Buffer.alloc(64);
  for (let i = 0; i < rounds; i++)
    h = createHash('sha256')
      .update(h)
      .update(JSON.stringify({ i, a: [i, i + 1] }))
      .digest();
  return h.length;
}

it('should pass', () => expect(work(200_000)).toBe(32));
it('should fail', () => expect(work(400_000)).toBe(32));
