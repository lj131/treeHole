/**
 * LipSyncEngine 测试
 * TDD: 先写测试，观看失败，再实现最小代码
 */

import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { LipSyncEngine } from './LipSyncEngine';
import type { LipSyncFrame } from '../../utils/mmdLipSync';

/**
 * mock 的 AnalyserNode / SourceNode —— 只声明引擎实际会调用的成员。
 *
 * 不用 `any`：那样会同时触发 `no-explicit-any`，而且丢掉拼写检查
 * （引擎改了成员名，这里不会报错）。
 */
interface MockAnalyser {
  fftSize: number;
  smoothingTimeConstant: number;
  frequencyBinCount: number;
  getByteFrequencyData: Mock<(data: Uint8Array) => void>;
  connect: Mock<() => void>;
  disconnect: Mock<() => void>;
}

interface MockSource {
  connect: Mock<() => void>;
  disconnect: Mock<() => void>;
  constructor: { name: string };
}

interface MockAudioContextInstance {
  resume: Mock<() => Promise<void>>;
  close: Mock<() => Promise<void>>;
  createAnalyser: Mock<() => MockAnalyser>;
  createMediaElementSource: Mock<() => MockSource>;
}

describe('LipSyncEngine', () => {
  let engine: LipSyncEngine;
  let mockAudioContextInstance: MockAudioContextInstance;
  let originalAudioContext: typeof globalThis.AudioContext;

  beforeEach(() => {
    // 保存原始 AudioContext
    originalAudioContext = globalThis.AudioContext;

    // Mock AudioContext 实例
    mockAudioContextInstance = {
      resume: vi.fn<() => Promise<void>>(() => Promise.resolve()),
      close: vi.fn<() => Promise<void>>(() => Promise.resolve()),
      createAnalyser: vi.fn<() => MockAnalyser>(() => ({
        fftSize: 256,
        smoothingTimeConstant: 0.3,
        frequencyBinCount: 128,
        getByteFrequencyData: vi.fn<(data: Uint8Array) => void>(),
        connect: vi.fn<() => void>(),
        disconnect: vi.fn<() => void>(),
      })),
      createMediaElementSource: vi.fn<() => MockSource>(() => ({
        connect: vi.fn<() => void>(),
        disconnect: vi.fn<() => void>(),
        constructor: { name: 'MediaElementAudioSourceNode' },
      })),
    };

    // Mock AudioContext 类
    class MockAudioContext {
      constructor() {
        Object.assign(this, mockAudioContextInstance);
      }
      resume = mockAudioContextInstance.resume;
      close = mockAudioContextInstance.close;
      createAnalyser = mockAudioContextInstance.createAnalyser;
      createMediaElementSource = mockAudioContextInstance.createMediaElementSource;
    }

    // 用断言而不是 @ts-ignore —— 断言是显式的，且不会顺手压掉旁边真实存在的错误
    globalThis.AudioContext = MockAudioContext as unknown as typeof AudioContext;

    // 在 mock 设置之后创建 engine
    engine = new LipSyncEngine();
  });

  afterEach(() => {
    engine.dispose();
    // 恢复原始 AudioContext
    globalThis.AudioContext = originalAudioContext;
  });

  describe('音频元素分析', () => {
    it('首次调用创建 MediaElementSource', () => {
      const audioEl = document.createElement('audio');
      const mockCallback = vi.fn<(intensity: number) => void>();

      engine.startElementAnalysis(audioEl, mockCallback);

      expect(mockAudioContextInstance.createMediaElementSource).toHaveBeenCalledWith(audioEl);
    });

    it('重复调用同一元素复用 MediaElementSource', () => {
      const audioEl = document.createElement('audio');
      const mockCallback = vi.fn<(intensity: number) => void>();

      engine.startElementAnalysis(audioEl, mockCallback);
      engine.startElementAnalysis(audioEl, mockCallback);

      expect(mockAudioContextInstance.createMediaElementSource).toHaveBeenCalledTimes(1);
    });
  });

  describe('MMD 频谱帧回调', () => {
    it('数值回调不变，同时额外拿到亮度帧', () => {
      const audioEl = document.createElement('audio');
      const numeric = vi.fn<(intensity: number) => void>();
      const onFrame = vi.fn<(frame: LipSyncFrame) => void>();

      engine.startElementAnalysis(audioEl, numeric, onFrame);
      const analyser = mockAudioContextInstance.createAnalyser.mock.results[0]!.value as MockAnalyser;
      analyser.getByteFrequencyData.mockImplementation((data: Uint8Array) => {
        // bin 0..3 是低频（约 0–680Hz）→ 亮度应当很低
        for (let i = 0; i < data.length; i++) data[i] = i < 4 ? 200 : 0;
      });
      // 重新开一次，让 analyze() 立刻跑一帧（mock 环境无 RAF 循环）
      engine.stop(false);
      engine.startElementAnalysis(audioEl, numeric, onFrame);

      expect(onFrame).toHaveBeenCalled();
      const frame = onFrame.mock.calls.at(-1)![0];
      expect(frame.intensity).toBeGreaterThan(0);
      expect(frame.brightness).not.toBeNull();
      expect(frame.brightness!).toBeLessThan(0.2);
      expect(numeric).toHaveBeenCalled();
    });

    it('停止时把帧也归零', () => {
      const audioEl = document.createElement('audio');
      const onFrame = vi.fn<(frame: LipSyncFrame) => void>();
      engine.startElementAnalysis(audioEl, undefined, onFrame);
      engine.stop(true);
      expect(onFrame).toHaveBeenCalledWith({ intensity: 0, brightness: null });
    });

    it('没有帧订阅者时不额外创建频谱计算（VRM 链路保持原样）', () => {
      const audioEl = document.createElement('audio');
      const numeric = vi.fn<(intensity: number) => void>();
      engine.startElementAnalysis(audioEl, numeric);
      expect(numeric).toHaveBeenCalledWith(0);
    });
  });

  describe('停止分析', () => {
    it('停止时发送强度 0', () => {
      const audioEl = document.createElement('audio');
      const mockCallback = vi.fn<(intensity: number) => void>();

      engine.startElementAnalysis(audioEl, mockCallback);
      engine.stop(true);

      expect(mockCallback).toHaveBeenCalledWith(0);
    });
  });
});
