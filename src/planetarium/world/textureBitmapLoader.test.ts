import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  bitmapDecodePath,
  loadStreamedTexture,
  PROBE_TIMEOUT_MS,
  redGreenReadbackOk,
  redReadbackOk,
  releaseBootWarmResponses,
  setBitmapProbeForTests,
  takeBootWarmResponse,
  textureLoader,
  TextureTransportError,
  warmBitmapUploadProbe,
} from './textureBitmapLoader';

/** A minimal ImageBitmap stand-in the loader can wrap and close. */
function fakeBitmap(width = 8, height = 4) {
  return { width, height, close: vi.fn() };
}

function deferredLoad() {
  const calls: Array<{ url: string; onLoad: (t: THREE.Texture) => void; onError: (e: unknown) => void }> = [];
  const spy = vi.spyOn(textureLoader, 'load').mockImplementation(
    ((url: string, onLoad?: (t: THREE.Texture) => void, _p?: unknown, onError?: (e: unknown) => void) => {
      calls.push({ url, onLoad: onLoad!, onError: onError! });
      return new THREE.Texture();
    }) as typeof textureLoader.load,
  );
  return { calls, spy };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  setBitmapProbeForTests(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('loadStreamedTexture', () => {
  it('decodes through the image path when the probe refuses, from the bytes it already fetched', async () => {
    setBitmapProbeForTests(false);
    // API present (else the sync no-API path short-circuits before the probe).
    vi.stubGlobal('createImageBitmap', vi.fn());
    const fetchSpy = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['map']) }));
    vi.stubGlobal('fetch', fetchSpy);
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    const { calls } = deferredLoad();
    const onLoad = vi.fn();
    loadStreamedTexture('textures/a.jpg', onLoad, vi.fn());
    await flush();
    // One transfer, and the image reads it back through an object URL rather
    // than asking the network for the same file again.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].url.startsWith('blob:')).toBe(true);
    expect(revoke).not.toHaveBeenCalled();
    const tex = new THREE.Texture();
    calls[0].onLoad(tex);
    expect(onLoad).toHaveBeenCalledWith(tex);
    expect(revoke).toHaveBeenCalledWith(calls[0].url);
    // The blob URL is nobody's business downstream: the texture is named
    // after the map it actually is.
    expect(tex.name).toBe('a.jpg');
    expect(tex.userData.sourceUrl).toBe('textures/a.jpg');
  });

  it('shares one transfer between image-fallback callers, each decoding its own image', async () => {
    setBitmapProbeForTests(false);
    vi.stubGlobal('createImageBitmap', vi.fn());
    let land!: () => void;
    const gate = new Promise<void>((r) => { land = r; });
    const fetchSpy = vi.fn(async () => { await gate; return { ok: true, blob: async () => new Blob(['map']) }; });
    vi.stubGlobal('fetch', fetchSpy);
    const { calls } = deferredLoad();
    const url = 'textures/tiles/earth-day.v2/16k/2_1.webp';
    const loads = [vi.fn(), vi.fn()];
    for (const onLoad of loads) loadStreamedTexture(url, onLoad, vi.fn());
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    land();
    await flush();
    // Each caller owns the texture it is handed, so each decodes its own
    // image from its own object URL.
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((c) => c.url)).size).toBe(2);
    for (let i = 0; i < loads.length; i++) {
      calls[i].onLoad(new THREE.Texture());
      expect(loads[i]).toHaveBeenCalledTimes(1);
    }
  });

  it('ends an image-fallback transfer only once the last caller has dropped it', async () => {
    setBitmapProbeForTests(false);
    vi.stubGlobal('createImageBitmap', vi.fn());
    const signals: AbortSignal[] = [];
    let land!: () => void;
    const gate = new Promise<void>((r) => { land = r; });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { signal: AbortSignal }) => {
      signals.push(init.signal);
      await gate;
      return { ok: true, blob: async () => new Blob(['map']) };
    }));
    deferredLoad();
    const url = 'textures/tiles/earth-day.v2/16k/4_1.webp';
    const first = new AbortController();
    const second = new AbortController();
    loadStreamedTexture(url, vi.fn(), vi.fn(), undefined, first.signal);
    loadStreamedTexture(url, vi.fn(), vi.fn(), undefined, second.signal);
    await flush();
    expect(signals).toHaveLength(1);
    first.abort();
    expect(signals[0].aborted).toBe(false); // the other caller still wants it
    second.abort();
    expect(signals[0].aborted).toBe(true);
    land();
  });

  it('ends the fetch when the caller aborts, and never starts one already aborted', async () => {
    setBitmapProbeForTests(true);
    const signals: AbortSignal[] = [];
    let land!: () => void;
    const gate = new Promise<void>((r) => { land = r; });
    const fetchSpy = vi.fn(async (_url: string, init: { signal: AbortSignal }) => {
      signals.push(init.signal);
      await gate;
      return { ok: true, blob: async () => new Blob() };
    });
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => fakeBitmap()));
    const live = new AbortController();
    loadStreamedTexture('textures/maps/c.jpg', vi.fn(), vi.fn(), undefined, live.signal);
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(signals[0].aborted).toBe(false);
    live.abort();
    expect(signals[0].aborted).toBe(true); // the only waiter is gone
    land();
    const gone = new AbortController();
    gone.abort();
    const onError = vi.fn();
    loadStreamedTexture('textures/maps/d.jpg', vi.fn(), onError, undefined, gone.signal);
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('shares one transfer between callers asking for the same map at once', async () => {
    setBitmapProbeForTests(true);
    let land!: () => void;
    const gate = new Promise<void>((r) => { land = r; });
    const fetchSpy = vi.fn(async () => { await gate; return { ok: true, blob: async () => new Blob() }; });
    const decode = vi.fn(async () => fakeBitmap());
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('createImageBitmap', decode);
    const url = 'textures/tiles/earth-bump/2k/2_1.webp';
    const loads = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    for (const onLoad of loads) loadStreamedTexture(url, onLoad, vi.fn());
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    land();
    await flush();
    await flush();
    // Every caller is served, each with its own decode and its own texture:
    // one of them disposing must not take the others' image away.
    expect(decode).toHaveBeenCalledTimes(4);
    const textures = loads.map((l) => {
      expect(l).toHaveBeenCalledTimes(1);
      return l.mock.calls[0][0] as THREE.Texture;
    });
    expect(new Set(textures.map((t) => t.image)).size).toBe(4);
    // A transfer that has landed is not reused: the next caller fetches.
    loadStreamedTexture(url, vi.fn(), vi.fn());
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('ends a shared transfer only once the last caller has dropped it', async () => {
    setBitmapProbeForTests(true);
    const signals: AbortSignal[] = [];
    let land!: () => void;
    const gate = new Promise<void>((r) => { land = r; });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { signal: AbortSignal }) => {
      signals.push(init.signal);
      await gate;
      return { ok: true, blob: async () => new Blob() };
    }));
    vi.stubGlobal('createImageBitmap', vi.fn(async () => fakeBitmap()));
    const url = 'textures/tiles/earth-bump/2k/3_1.webp';
    const first = new AbortController();
    const second = new AbortController();
    loadStreamedTexture(url, vi.fn(), vi.fn(), undefined, first.signal);
    loadStreamedTexture(url, vi.fn(), vi.fn(), undefined, second.signal);
    await flush();
    expect(signals).toHaveLength(1);
    first.abort();
    expect(signals[0].aborted).toBe(false); // the other caller still wants it
    second.abort();
    expect(signals[0].aborted).toBe(true);
    land();
  });

  it('fetches a reload past the HTTP cache, and every other load exactly as it always was', async () => {
    setBitmapProbeForTests(true);
    const inits: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: Record<string, unknown>) => {
      inits.push(init);
      return { ok: true, blob: async () => new Blob() };
    }));
    vi.stubGlobal('createImageBitmap', vi.fn(async () => fakeBitmap()));
    const plain = vi.fn();
    const reload = vi.fn();
    // The texture ladder and the durable seam pass no options at all.
    loadStreamedTexture('textures/tiles/mercury.v2/16k/7_1.webp', plain, vi.fn());
    await flush();
    loadStreamedTexture('textures/tiles/mercury.v2/16k/5_1.webp', reload, vi.fn(), undefined, undefined, { reload: true });
    await flush();
    expect(plain).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(inits).toHaveLength(2);
    expect(Object.keys(inits[0])).toEqual(['signal']);
    expect(inits[1]).toMatchObject({ cache: 'reload' });
    expect(inits[1].signal).toBeInstanceOf(AbortSignal);
  });

  it('never joins a reload to a plain transfer in the air, while plain callers still share theirs', async () => {
    setBitmapProbeForTests(true);
    const inits: Array<{ cache?: string; signal: AbortSignal }> = [];
    let land!: () => void;
    const gate = new Promise<void>((r) => { land = r; });
    const fetchSpy = vi.fn(async (_url: string, init: { cache?: string; signal: AbortSignal }) => {
      inits.push(init);
      await gate;
      return { ok: true, blob: async () => new Blob() };
    });
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => fakeBitmap()));
    const url = 'textures/tiles/earth-bump/2k/5_2.webp';
    const loads = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    loadStreamedTexture(url, loads[0], vi.fn());
    loadStreamedTexture(url, loads[1], vi.fn(), undefined, undefined, { reload: true });
    loadStreamedTexture(url, loads[2], vi.fn());
    loadStreamedTexture(url, loads[3], vi.fn(), undefined, undefined, { reload: true });
    await flush();
    // One plain transfer for the two plain callers, one reload for the two
    // reloads: the plain one may be what the cache is answering with a
    // refusal it was told to keep.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(inits.map((i) => i.cache)).toEqual([undefined, 'reload']);
    land();
    await flush();
    await flush();
    for (const l of loads) expect(l).toHaveBeenCalledTimes(1);
  });

  it('ends a reload transfer when its last caller drops it, and forgets a settled one', async () => {
    setBitmapProbeForTests(true);
    const signals: AbortSignal[] = [];
    let status = 403;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { signal: AbortSignal }) => {
      signals.push(init.signal);
      return { ok: status === 200, status, blob: async () => new Blob() };
    }));
    vi.stubGlobal('createImageBitmap', vi.fn(async () => fakeBitmap()));
    const url = 'textures/tiles/mercury.v2/16k/3_2.webp';
    const reload = { reload: true };
    const failed = vi.fn();
    loadStreamedTexture(url, vi.fn(), failed, undefined, undefined, reload);
    await flush();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(String((failed.mock.calls[0][0] as Error).message)).toContain('HTTP 403');
    // The refusal is not held for the next retry: it asks the host again.
    status = 200;
    const landed = vi.fn();
    loadStreamedTexture(url, landed, vi.fn(), undefined, undefined, reload);
    await flush();
    expect(signals).toHaveLength(2);
    expect(landed).toHaveBeenCalledTimes(1);
    // A reload whose only caller lets go is aborted like a plain one.
    let hold!: () => void;
    const gate = new Promise<void>((r) => { hold = r; });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { signal: AbortSignal }) => {
      signals.push(init.signal);
      await gate;
      return { ok: true, blob: async () => new Blob() };
    }));
    const caller = new AbortController();
    loadStreamedTexture(url, vi.fn(), vi.fn(), undefined, caller.signal, reload);
    await flush();
    expect(signals).toHaveLength(3);
    caller.abort();
    expect(signals[2].aborted).toBe(true);
    hold();
  });

  it('never drinks the boot fetch-warm for a reload', async () => {
    setBitmapProbeForTests(true);
    const fetchSpy = vi.fn(async () => ({ ok: true, blob: async () => new Blob() }));
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => fakeBitmap()));
    const warmed = Promise.resolve({ ok: true, blob: async () => new Blob() });
    vi.stubGlobal('__bootTexWarm', new Map([['textures/warm-reload.webp', warmed]]));
    const onLoad = vi.fn();
    loadStreamedTexture('textures/warm-reload.webp', onLoad, vi.fn(), undefined, undefined, { reload: true });
    await flush();
    // The warm is a plain fetch, so a reload goes to the network instead.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(takeBootWarmResponse('textures/warm-reload.webp')).toBe(warmed);
  });

  it('delivers a pre-flipped bitmap texture when the probe passes', async () => {
    setBitmapProbeForTests(true);
    const bitmap = fakeBitmap();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob() })));
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
    const { calls } = deferredLoad();
    const onLoad = vi.fn();
    loadStreamedTexture('textures/maps/b.jpg?v=2', onLoad, vi.fn());
    await flush();
    expect(calls).toHaveLength(0);
    expect(onLoad).toHaveBeenCalledTimes(1);
    const tex = onLoad.mock.calls[0][0] as THREE.Texture;
    expect(tex.image).toBe(bitmap);
    expect(tex.flipY).toBe(false);
    expect(tex.name).toBe('b.jpg');
    expect(tex.userData.sourceUrl).toBe('textures/maps/b.jpg?v=2');
    // Disposal is the end of the texture's life — the decoded bitmap goes too.
    tex.dispose();
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('never starts the fetch when interest lapsed during the probe', async () => {
    setBitmapProbeForTests(true);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('createImageBitmap', vi.fn());
    const { calls } = deferredLoad();
    const onError = vi.fn();
    loadStreamedTexture('textures/8k/f.jpg', vi.fn(), onError, () => false);
    await flush();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toBeInstanceOf(TextureTransportError);
  });

  it('skips the decoder fallback when interest lapsed mid-decode', async () => {
    setBitmapProbeForTests(true);
    let wanted = true;
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob() })));
    vi.stubGlobal('createImageBitmap', vi.fn(async () => {
      wanted = false; // superseded while decoding
      throw new Error('decoder died');
    }));
    const { calls } = deferredLoad();
    const onError = vi.fn();
    loadStreamedTexture('textures/8k/g.jpg', vi.fn(), onError, () => wanted);
    await flush();
    expect(calls).toHaveLength(0);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('declines the decode when interest lapsed while the bytes were in the air', async () => {
    setBitmapProbeForTests(true);
    const cib = vi.fn(async () => fakeBitmap());
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob() })));
    vi.stubGlobal('createImageBitmap', cib);
    const { calls } = deferredLoad();
    const onLoad = vi.fn();
    const onError = vi.fn();
    loadStreamedTexture('textures/8k/e.jpg', onLoad, onError, () => false);
    await flush();
    expect(cib).not.toHaveBeenCalled();
    expect(onLoad).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toBeInstanceOf(TextureTransportError);
  });

  it('surfaces transport failures to onError without a decoder fallback', async () => {
    setBitmapProbeForTests(true);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, blob: async () => new Blob() })));
    vi.stubGlobal('createImageBitmap', vi.fn());
    const { calls } = deferredLoad();
    const onError = vi.fn();
    loadStreamedTexture('textures/c.jpg', vi.fn(), onError);
    await flush();
    expect(calls).toHaveLength(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toBeInstanceOf(TextureTransportError);
  });

  it('spends one image decode of the same bytes on a bitmap decode failure', async () => {
    setBitmapProbeForTests(true);
    const fetchSpy = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['map']) }));
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('too large'); }));
    const { calls } = deferredLoad();
    const onLoad = vi.fn();
    const onError = vi.fn();
    loadStreamedTexture('textures/d.jpg', onLoad, onError);
    await flush();
    expect(onError).not.toHaveBeenCalled();
    // The fallback decodes the bytes in hand: the file is fetched once.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].url.startsWith('blob:')).toBe(true);
    const tex = new THREE.Texture();
    calls[0].onLoad(tex);
    expect(onLoad).toHaveBeenCalledWith(tex);
  });

  it('drinks the boot fetch-warm instead of fetching the same URL again', async () => {
    setBitmapProbeForTests(true);
    const bitmap = fakeBitmap();
    const fetchSpy = vi.fn(async () => ({ ok: true, blob: async () => new Blob() }));
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
    const warmed = Promise.resolve({ ok: true, blob: async () => new Blob() });
    vi.stubGlobal('__bootTexWarm', new Map([['textures/warm.webp', warmed]]));
    const onLoad = vi.fn();
    loadStreamedTexture('textures/warm.webp', onLoad, vi.fn());
    await flush();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(onLoad).toHaveBeenCalledTimes(1);
  });
});

describe('loadStreamedTexture after the worker retires', () => {
  class FakeWorker {
    static instances: FakeWorker[] = [];
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    onmessageerror: (() => void) | null = null;
    posted: unknown[] = [];
    constructor() {
      FakeWorker.instances.push(this);
    }
    postMessage(msg: unknown) {
      this.posted.push(msg);
    }
    terminate() {}
  }
  function armWorker() {
    FakeWorker.instances = [];
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:decoder'), revokeObjectURL: vi.fn() });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob() })));
  }

  it('goes to the shared loader when this thread never passed the probe', async () => {
    armWorker();
    const mainDecode = vi.fn(async () => fakeBitmap());
    vi.stubGlobal('createImageBitmap', mainDecode);
    const { loadStreamedTexture, setBitmapProbeForTests, bitmapDecodePath } = await import('./textureBitmapLoader');
    setBitmapProbeForTests(true, { worker: true, main: false });
    expect(bitmapDecodePath()).toBe('worker');
    const { calls } = deferredLoad();
    const onLoad = vi.fn();
    loadStreamedTexture('textures/w.jpg', onLoad, vi.fn());
    await flush();
    expect(FakeWorker.instances[0].posted).toHaveLength(1);
    FakeWorker.instances[0].onerror!({ message: 'worker died' });
    await flush();
    // The request in flight fell back to the loader (one decode failure = one
    // fallback), on the bytes already fetched rather than a second transfer...
    expect(calls.map((c) => c.url)).toEqual(['blob:decoder']);
    expect(mainDecode).not.toHaveBeenCalled();
    // ...and so does every later map: this thread is unverified, so the shared
    // transfer's bytes go straight to the image path.
    expect(bitmapDecodePath()).toBe('loader');
    loadStreamedTexture('textures/x.jpg', vi.fn(), vi.fn());
    await flush();
    await flush();
    expect(calls.map((c) => c.url)).toEqual(['blob:decoder', 'blob:decoder']);
    expect(mainDecode).not.toHaveBeenCalled();
  });

  it('decodes on this thread after a worker failure when this thread passed the probe', async () => {
    armWorker();
    const mainDecode = vi.fn(async () => fakeBitmap());
    vi.stubGlobal('createImageBitmap', mainDecode);
    const { loadStreamedTexture, setBitmapProbeForTests, bitmapDecodePath } = await import('./textureBitmapLoader');
    setBitmapProbeForTests(true, { worker: true, main: true });
    const { calls } = deferredLoad();
    loadStreamedTexture('textures/w.jpg', vi.fn(), vi.fn());
    await flush();
    FakeWorker.instances[0].onerror!({ message: 'worker died' });
    await flush();
    expect(bitmapDecodePath()).toBe('main-thread');
    // The bytes were already fetched, so the dropped request finishes on this
    // thread rather than paying a second download through the loader.
    expect(calls).toHaveLength(0);
    expect(mainDecode).toHaveBeenCalledTimes(1);
    const onLoad = vi.fn();
    loadStreamedTexture('textures/y.jpg', onLoad, vi.fn());
    await flush();
    await flush();
    expect(mainDecode).toHaveBeenCalledWith(expect.any(Blob), { imageOrientation: 'flipY', premultiplyAlpha: 'none' });
    expect(onLoad).toHaveBeenCalled();
  });
});

describe('the flip probe itself', () => {
  /** A worker that takes every request and never answers. */
  class StalledWorker {
    static instances: StalledWorker[] = [];
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    onmessageerror: (() => void) | null = null;
    posted: unknown[] = [];
    terminated = false;
    constructor() {
      StalledWorker.instances.push(this);
    }
    postMessage(msg: unknown) { this.posted.push(msg); }
    terminate() { this.terminated = true; }
  }

  /** A GL double for the probe's upload-and-read-back check. `px` is what
   *  readPixels hands back; null means the framebuffer never completes, which
   *  is how a real device tells the probe to try the canvas instead. */
  function fakeRenderer(px: number[] | null): THREE.WebGLRenderer {
    const gl = {
      TEXTURE_BINDING_2D: 1, FRAMEBUFFER_BINDING: 2, UNPACK_FLIP_Y_WEBGL: 3,
      UNPACK_PREMULTIPLY_ALPHA_WEBGL: 4, UNPACK_COLORSPACE_CONVERSION_WEBGL: 5,
      TEXTURE_2D: 6, RGBA: 7, UNSIGNED_BYTE: 8, TEXTURE_MIN_FILTER: 9,
      TEXTURE_MAG_FILTER: 10, NEAREST: 11, FRAMEBUFFER: 12, COLOR_ATTACHMENT0: 13,
      FRAMEBUFFER_COMPLETE: 14, NONE: 0, NO_ERROR: 0,
      getParameter: () => null,
      createTexture: () => ({}),
      createFramebuffer: () => ({}),
      bindTexture() {}, pixelStorei() {}, texImage2D() {}, texParameteri() {},
      framebufferTexture2D() {},
      checkFramebufferStatus: () => (px ? 14 : 0),
      readPixels: (_x: number, _y: number, _w: number, _h: number, _f: number, _t: number, out: Uint8Array) => {
        out.set(px!);
      },
      getError: () => 0,
      deleteFramebuffer() {}, deleteTexture() {},
    };
    return {
      getContext: () => gl,
      state: { bindFramebuffer() {} },
    } as unknown as THREE.WebGLRenderer;
  }

  /** A canvas whose 2D context reports `px`, for the no-framebuffer path. */
  function stubCanvas(px: number[]): void {
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0, height: 0,
        getContext: () => ({
          drawImage() {},
          getImageData: () => ({ data: Uint8ClampedArray.from(px) }),
        }),
      }),
    });
  }

  const INVERTED = [0, 0, 0, 255, 255, 255, 255, 255];
  const BLANK = [0, 0, 0, 0, 0, 0, 0, 0];

  afterEach(() => {
    vi.useRealTimers();
    setBitmapProbeForTests(null);
  });

  it('refuses a blank readback: a silently failed draw is not a pass', async () => {
    // Zeroed pixels satisfy "red < 128" on their own — the probe demands the
    // whole inverted pattern, alpha included, or a decoder that never drew
    // anything would be called verified.
    vi.stubGlobal('Worker', undefined);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => fakeBitmap(1, 2)));
    setBitmapProbeForTests(null);
    warmBitmapUploadProbe(fakeRenderer(BLANK));
    await flush();
    expect(bitmapDecodePath()).toBe('loader');
  });

  it('accepts the inverted readback through a real upload', async () => {
    vi.stubGlobal('Worker', undefined);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => fakeBitmap(1, 2)));
    setBitmapProbeForTests(null);
    warmBitmapUploadProbe(fakeRenderer(INVERTED));
    await flush();
    expect(bitmapDecodePath()).toBe('main-thread');
  });

  it('falls to the canvas check when no framebuffer completes', async () => {
    // A GPU that cannot give the probe a complete framebuffer must not be
    // called broken: the canvas draw answers the same question, less directly.
    vi.stubGlobal('Worker', undefined);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => fakeBitmap(1, 2)));
    stubCanvas(INVERTED);
    setBitmapProbeForTests(null);
    warmBitmapUploadProbe(fakeRenderer(null));
    await flush();
    expect(bitmapDecodePath()).toBe('main-thread');
  });

  it('gives up on a worker that never answers the probe and keeps this thread', async () => {
    vi.useFakeTimers();
    StalledWorker.instances = [];
    vi.stubGlobal('Worker', StalledWorker);
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:decoder'), revokeObjectURL: vi.fn() });
    vi.stubGlobal('createImageBitmap', vi.fn(async () => fakeBitmap(1, 2)));
    setBitmapProbeForTests(null);
    warmBitmapUploadProbe(fakeRenderer(INVERTED));
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS + 1);
    // The worker got its request and never replied, so it is retired and this
    // thread — which passed its own probe — serves every map.
    expect(StalledWorker.instances[0].posted).toHaveLength(1);
    expect(StalledWorker.instances[0].terminated).toBe(true);
    expect(bitmapDecodePath()).toBe('main-thread');
  });
});

describe('a worker that stays alive but refuses one image', () => {
  class FakeWorker {
    static instances: FakeWorker[] = [];
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    onmessageerror: (() => void) | null = null;
    posted: Array<{ id: number }> = [];
    constructor() {
      FakeWorker.instances.push(this);
    }
    postMessage(msg: { id: number }) {
      this.posted.push(msg);
    }
    terminate() {}
  }

  it('spends the one loader fallback, not a second full-size decode on this thread', async () => {
    FakeWorker.instances = [];
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:decoder'), revokeObjectURL: vi.fn() });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob() })));
    const mainDecode = vi.fn(async () => fakeBitmap());
    vi.stubGlobal('createImageBitmap', mainDecode);
    const { loadStreamedTexture, setBitmapProbeForTests } = await import('./textureBitmapLoader');
    setBitmapProbeForTests(true, { worker: true, main: true });
    const { calls } = deferredLoad();
    loadStreamedTexture('textures/z.jpg', vi.fn(), vi.fn());
    await flush();
    const worker = FakeWorker.instances[0];
    expect(worker.posted).toHaveLength(1);
    worker.onmessage!({ data: { id: worker.posted[0].id, error: 'out of memory' } });
    await flush();
    await flush();
    expect(mainDecode).not.toHaveBeenCalled();
    // The fallback decodes the bytes already in hand, never a second transfer.
    expect(calls.map((c) => c.url)).toEqual(['blob:decoder']);
  });
});

describe('takeBootWarmResponse', () => {
  it('hands a warmed promise over exactly once', () => {
    const warmed = Promise.resolve(new Response());
    vi.stubGlobal('__bootTexWarm', new Map([['textures/a.webp', warmed]]));
    expect(takeBootWarmResponse('textures/a.webp')).toBe(warmed);
    // A Response body is single-use, and a taken entry must never serve a
    // later retry — the second asker fetches fresh.
    expect(takeBootWarmResponse('textures/a.webp')).toBeUndefined();
    expect(takeBootWarmResponse('textures/other.webp')).toBeUndefined();
  });

  it('is absent-safe before the warm script has run', () => {
    expect(takeBootWarmResponse('textures/a.webp')).toBeUndefined();
  });

  it('drinks the warmed body when the probe sends the bytes to the image path', async () => {
    // An untaken warm entry keeps its unread body buffered by the browser for
    // the session — and the map is downloaded a second time. On a platform
    // that fails the probe the shared transfer takes the warmed response and
    // the image path decodes those bytes: one transfer, no second fetch.
    setBitmapProbeForTests(false);
    vi.stubGlobal('createImageBitmap', vi.fn());
    const response = new Response('bytes');
    const cancel = vi.spyOn(response.body!, 'cancel').mockResolvedValue(undefined);
    vi.stubGlobal('__bootTexWarm', new Map([['textures/a.webp', Promise.resolve(response)]]));
    const { calls } = deferredLoad();
    loadStreamedTexture('textures/a.webp', vi.fn(), vi.fn());
    await flush();
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/^blob:/);
    expect(cancel).not.toHaveBeenCalled();
    expect(takeBootWarmResponse('textures/a.webp')).toBeUndefined();
  });

  it('cancels the warmed body when there is no bitmap API at all', async () => {
    // The synchronous loader path has no transfer of its own to feed the
    // warmed bytes into, so the entry is taken and its body cancelled rather
    // than left buffered for the session beside the loader's own download.
    vi.stubGlobal('createImageBitmap', undefined);
    const response = new Response('bytes');
    const cancel = vi.spyOn(response.body!, 'cancel').mockResolvedValue(undefined);
    vi.stubGlobal('__bootTexWarm', new Map([['textures/a.webp', Promise.resolve(response)]]));
    const { calls } = deferredLoad();
    loadStreamedTexture('textures/a.webp', vi.fn(), vi.fn());
    await flush();
    expect(calls.map((c) => c.url)).toEqual(['textures/a.webp']);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(takeBootWarmResponse('textures/a.webp')).toBeUndefined();
  });

  it('lets go of every entry nobody claimed once boot has asked for everything', async () => {
    const response = new Response('bytes');
    const cancel = vi.spyOn(response.body!, 'cancel').mockResolvedValue(undefined);
    vi.stubGlobal('__bootTexWarm', new Map([['textures/left.webp', Promise.resolve(response)]]));
    releaseBootWarmResponses();
    await flush();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect((globalThis as { __bootTexWarm?: unknown }).__bootTexWarm).toBeUndefined();
    // Idempotent: a second activation must not throw on the missing global.
    expect(() => releaseBootWarmResponses()).not.toThrow();
  });
});

describe('WorkerBitmapDecoder', () => {
  /** A Worker double: records posted requests, lets the test answer them. */
  class FakeWorker {
    static instances: FakeWorker[] = [];
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    onmessageerror: (() => void) | null = null;
    posted: Array<{ id: number; source: unknown; opts: unknown }> = [];
    terminated = false;
    constructor(public url: string) {
      FakeWorker.instances.push(this);
    }
    postMessage(msg: { id: number; source: unknown; opts: unknown }) {
      this.posted.push(msg);
    }
    terminate() {
      this.terminated = true;
    }
  }

  function withFakeWorker() {
    FakeWorker.instances = [];
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:decoder'), revokeObjectURL: vi.fn() });
    vi.stubGlobal('Blob', class { constructor(public parts: unknown[], public opts: unknown) {} });
  }

  it('matches each reply to its request by id and resolves with the transferred bitmap', async () => {
    withFakeWorker();
    const { WorkerBitmapDecoder } = await import('./textureBitmapLoader');
    const decoder = new WorkerBitmapDecoder();
    const a = decoder.decode(new Blob() as Blob, { imageOrientation: 'flipY' });
    const b = decoder.decode(new Blob() as Blob, { imageOrientation: 'flipY' });
    const worker = FakeWorker.instances[0];
    expect(worker.posted.map((m) => m.id)).toEqual([1, 2]);
    expect(worker.posted[0].opts).toEqual({ imageOrientation: 'flipY' });
    const bitmapB = fakeBitmap(2, 2);
    const bitmapA = fakeBitmap(4, 4);
    worker.onmessage!({ data: { id: 2, bitmap: bitmapB } });
    worker.onmessage!({ data: { id: 1, bitmap: bitmapA } });
    expect(await a).toBe(bitmapA);
    expect(await b).toBe(bitmapB);
    expect(decoder.usable).toBe(true);
    // The first reply proved the script loaded: its blob URL is released once.
    expect((URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect((URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('blob:decoder');
  });

  it('pings an overdue worker and retires it only when the ping goes unanswered', async () => {
    withFakeWorker();
    vi.useFakeTimers();
    try {
      const { WorkerBitmapDecoder, DECODE_TIMEOUT_MS, PING_TIMEOUT_MS } = await import('./textureBitmapLoader');
      const decoder = new WorkerBitmapDecoder();
      const hung = decoder.decode(new Blob() as Blob, {});
      const rejected = vi.fn();
      hung.catch(rejected);
      const worker = FakeWorker.instances[0];
      await vi.advanceTimersByTimeAsync(DECODE_TIMEOUT_MS - 1);
      expect(worker.posted).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2);
      // Expiry is a question, not a verdict: a ping the worker cannot decode.
      expect(worker.posted).toHaveLength(2);
      expect(worker.posted[1].source).toBeNull();
      expect(rejected).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(PING_TIMEOUT_MS + 1);
      expect(rejected).toHaveBeenCalledTimes(1);
      expect(String(rejected.mock.calls[0][0])).toMatch(/unresponsive/);
      expect(decoder.usable).toBe(false);
      expect(worker.terminated).toBe(true);
      expect((URL.revokeObjectURL as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a live worker whose one decode is slow: re-arms after the ping, gives up on that request alone', async () => {
    withFakeWorker();
    vi.useFakeTimers();
    try {
      const { WorkerBitmapDecoder, DECODE_TIMEOUT_MS } = await import('./textureBitmapLoader');
      const decoder = new WorkerBitmapDecoder();
      const slow = decoder.decode(new Blob() as Blob, {});
      const rejected = vi.fn();
      slow.catch(rejected);
      const worker = FakeWorker.instances[0];
      await vi.advanceTimersByTimeAsync(DECODE_TIMEOUT_MS + 1);
      const ping = worker.posted[1];
      worker.onmessage!({ data: { id: ping.id, error: 'not decodable' } });
      await vi.advanceTimersByTimeAsync(DECODE_TIMEOUT_MS - 10);
      expect(rejected).not.toHaveBeenCalled();
      expect(decoder.usable).toBe(true);
      // Second expiry with a worker that answered: only this decode is given up.
      await vi.advanceTimersByTimeAsync(20);
      expect(rejected).toHaveBeenCalledTimes(1);
      expect(String(rejected.mock.calls[0][0])).toMatch(/gave up/);
      expect(decoder.usable).toBe(true);
      expect(worker.terminated).toBe(false);
      // A late reply to the abandoned request is closed, not leaked.
      const late = fakeBitmap();
      worker.onmessage!({ data: { id: worker.posted[0].id, bitmap: late } });
      expect(late.close).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-arms instead of pinging while the page is hidden (the worker is frozen with it)', async () => {
    withFakeWorker();
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    vi.useFakeTimers();
    try {
      const { WorkerBitmapDecoder, DECODE_TIMEOUT_MS } = await import('./textureBitmapLoader');
      const decoder = new WorkerBitmapDecoder();
      const frozen = decoder.decode(new Blob() as Blob, {});
      const rejected = vi.fn();
      frozen.catch(rejected);
      const worker = FakeWorker.instances[0];
      await vi.advanceTimersByTimeAsync(3 * DECODE_TIMEOUT_MS + 3);
      expect(worker.posted).toHaveLength(1);
      expect(rejected).not.toHaveBeenCalled();
      expect(decoder.usable).toBe(true);
      // Back in the foreground, the decode completes as if nothing happened.
      const bitmap = fakeBitmap();
      worker.onmessage!({ data: { id: worker.posted[0].id, bitmap } });
      expect(await frozen).toBe(bitmap);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a reply clears its timer: a worker is never suspected for a decode it finished', async () => {
    withFakeWorker();
    vi.useFakeTimers();
    try {
      const { WorkerBitmapDecoder, DECODE_TIMEOUT_MS } = await import('./textureBitmapLoader');
      const decoder = new WorkerBitmapDecoder();
      const done = decoder.decode(new Blob() as Blob, {});
      const worker = FakeWorker.instances[0];
      worker.onmessage!({ data: { id: worker.posted[0].id, bitmap: fakeBitmap() } });
      await done;
      await vi.advanceTimersByTimeAsync(2 * DECODE_TIMEOUT_MS + 2);
      expect(worker.posted).toHaveLength(1);
      expect(decoder.usable).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retires when the request cannot even be posted', async () => {
    withFakeWorker();
    const { WorkerBitmapDecoder } = await import('./textureBitmapLoader');
    const post = FakeWorker.prototype.postMessage;
    FakeWorker.prototype.postMessage = () => { throw new Error('DataCloneError'); };
    try {
      const decoder = new WorkerBitmapDecoder();
      await expect(decoder.decode(new Blob() as Blob, {})).rejects.toThrow('DataCloneError');
      expect(decoder.usable).toBe(false);
    } finally {
      FakeWorker.prototype.postMessage = post;
    }
  });

  it('rejects a request the worker reports as failed, and stays usable for the next', async () => {
    withFakeWorker();
    const { WorkerBitmapDecoder } = await import('./textureBitmapLoader');
    const decoder = new WorkerBitmapDecoder();
    const failed = decoder.decode(new Blob() as Blob, {});
    FakeWorker.instances[0].onmessage!({ data: { id: 1, error: 'decode failed' } });
    await expect(failed).rejects.toThrow('decode failed');
    expect(decoder.usable).toBe(true);
    expect(FakeWorker.instances[0].terminated).toBe(false);
  });

  it('retires on a worker error: every request in flight rejects, later ones are refused, a stray reply is closed', async () => {
    withFakeWorker();
    const { WorkerBitmapDecoder } = await import('./textureBitmapLoader');
    const decoder = new WorkerBitmapDecoder();
    const one = decoder.decode(new Blob() as Blob, {});
    const two = decoder.decode(new Blob() as Blob, {});
    const worker = FakeWorker.instances[0];
    worker.onerror!({ message: 'script blew up' });
    await expect(one).rejects.toThrow('script blew up');
    await expect(two).rejects.toThrow('script blew up');
    expect(worker.terminated).toBe(true);
    expect(decoder.usable).toBe(false);
    await expect(decoder.decode(new Blob() as Blob, {})).rejects.toThrow('retired');
    expect(FakeWorker.instances).toHaveLength(1);
    // A reply that arrives after the retire has nobody waiting: its bitmap is freed.
    const stray = fakeBitmap();
    worker.onmessage!({ data: { id: 1, bitmap: stray } });
    expect(stray.close).toHaveBeenCalled();
  });
});

describe('the narrow-upload readback rules', () => {
  // The probe uploads a white-over-black 1×2 bitmap in a storage narrower than
  // its RGBA and reads it back; these are the two readbacks a device has to
  // produce for its masks (one channel) and its normal maps (two) to be stored
  // that way. A fake context answers every readback alike, so the rules are
  // held here on the bytes themselves.
  const whiteThenBlack = (rgbaOfWhite: number[]) => Uint8Array.from([...rgbaOfWhite, 0, 0, 0, 255]);
  const blackThenWhite = (rgbaOfWhite: number[]) => Uint8Array.from([0, 0, 0, 255, ...rgbaOfWhite]);

  it('one channel: red carries the row, green and blue read zero, alpha one — either way up', () => {
    expect(redReadbackOk(whiteThenBlack([255, 0, 0, 255]))).toBe(true);
    expect(redReadbackOk(blackThenWhite([255, 0, 0, 255]))).toBe(true);
    // The RGBA upload's own readback is not a one-channel pass: green and
    // blue carry the white too.
    expect(redReadbackOk(whiteThenBlack([255, 255, 255, 255]))).toBe(false);
    // Nor is a texture of nothing.
    expect(redReadbackOk(new Uint8Array(8))).toBe(false);
  });

  it('two channels: red and green carry the row, blue reads zero, alpha one', () => {
    expect(redGreenReadbackOk(whiteThenBlack([255, 255, 0, 255]))).toBe(true);
    expect(redGreenReadbackOk(blackThenWhite([255, 255, 0, 255]))).toBe(true);
    // A one-channel readback is not a two-channel pass (green lost the row),
    // and neither is the RGBA one (blue kept it).
    expect(redGreenReadbackOk(whiteThenBlack([255, 0, 0, 255]))).toBe(false);
    expect(redGreenReadbackOk(whiteThenBlack([255, 255, 255, 255]))).toBe(false);
    expect(redGreenReadbackOk(new Uint8Array(8))).toBe(false);
  });
});
