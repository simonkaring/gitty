import { expect, it, vi } from 'vitest';
import { remoteAndRefresh } from './remoteFlow';
import type { native } from './native';

it.each([
  { code: 'mutationUnverified', message: 'Unknown outcome' },
  Object.assign(new Error('Unknown outcome'), { code: 'mutationUnverified' }),
])('keeps the write code when reconciliation also fails', async error => {
  const invoke = vi.fn().mockRejectedValue(error) as typeof native;
  const reload = vi.fn().mockRejectedValue(new Error('Snapshot unavailable'));
  expect(await remoteAndRefresh('h', 'repository_remote_action', {}, reload, () => true, invoke)).toEqual({
    error: 'Unknown outcome', errorCode: 'mutationUnverified', refreshError: 'Snapshot unavailable',
  });
  expect(invoke).toHaveBeenCalledOnce();
  expect(reload).toHaveBeenCalledOnce();
});
