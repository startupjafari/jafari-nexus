import { describe, expect, it } from 'vitest';

import { isSoftwareRenderer, wantsWebgl } from './registry';

describe('terminal renderer choice', () => {
  it('recognises software GL implementations', () => {
    for (const name of [
      'llvmpipe (LLVM 19.1.7, 256 bits)',
      'Mesa softpipe',
      'Google SwiftShader',
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)',
      'Microsoft Basic Render Driver',
      'lavapipe',
    ])
      expect(isSoftwareRenderer(name), name).toBe(true);
    for (const name of [
      'Mesa Intel(R) UHD Graphics 730 (ADL-S GT1)',
      'D3D12 (Intel(R) UHD Graphics 730)',
      'Apple M2',
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    ])
      expect(isSoftwareRenderer(name), name).toBe(false);
  });

  it('auto uses WebGL only with a GPU; explicit choices win', () => {
    expect(wantsWebgl('auto', false)).toBe(true);
    expect(wantsWebgl('auto', true)).toBe(false);
    expect(wantsWebgl('webgl', true)).toBe(true);
    expect(wantsWebgl('dom', false)).toBe(false);
  });
});
