import { expect, it } from 'vitest';
import { sameDevice } from './fs-identity';

it('aceita volume não informado só no Windows e recusa volumes diferentes', () => {
  expect(sameDevice(0, 3367523875, 'win32')).toBe(true);
  expect(sameDevice('3367523875', '0', 'win32')).toBe(true);
  expect(sameDevice(1, 2, 'win32')).toBe(false);
  expect(sameDevice(0, 2, 'linux')).toBe(false);
  expect(sameDevice('7', '7', 'linux')).toBe(true);
});
