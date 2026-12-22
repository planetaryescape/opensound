import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import {
  acquireSpotifyWebPlayer,
  isWebPlaybackSdkSupported,
  makeSpotifyWebPlayer,
  type SpotifySdkDeviceEvent,
  type SpotifySdkErrorEvent,
  type SpotifySdkNamespace,
  type SpotifySdkPlayer,
  type SpotifySdkPlayerInit,
  type SpotifyWebPlaybackState,
  type SpotifyWebPlayerSnapshot,
} from "./SpotifyWebPlayer";

class FakeSdkPlayer implements SpotifySdkPlayer {
  public readonly init: SpotifySdkPlayerInit;
  public connected = false;
  public disconnected = false;
  public activated = false;
  public paused = false;
  public resumed = false;
  public toggled = false;
  public shouldConnect = true;
  private readonly handlers = new Map<string, Array<(payload: unknown) => void>>();

  public constructor(init: SpotifySdkPlayerInit) {
    this.init = init;
  }

  public async connect(): Promise<boolean> {
    this.connected = this.shouldConnect;
    return this.shouldConnect;
  }

  public disconnect(): void {
    this.disconnected = true;
  }

  public async activateElement(): Promise<void> {
    this.activated = true;
  }

  public async togglePlay(): Promise<void> {
    this.toggled = true;
  }

  public async pause(): Promise<void> {
    this.paused = true;
  }

  public async resume(): Promise<void> {
    this.resumed = true;
  }

  public async nextTrack(): Promise<void> {}
  public async previousTrack(): Promise<void> {}
  public async seek(_positionMs: number): Promise<void> {}
  public async setVolume(_volume: number): Promise<void> {}
  public async getCurrentState(): Promise<SpotifyWebPlaybackState | null> {
    return null;
  }

  public addListener(
    event: "ready" | "not_ready",
    listener: (payload: SpotifySdkDeviceEvent) => void,
  ): boolean;
  public addListener(
    event: "initialization_error" | "authentication_error" | "account_error" | "playback_error",
    listener: (payload: SpotifySdkErrorEvent) => void,
  ): boolean;
  public addListener(
    event: "player_state_changed",
    listener: (state: SpotifyWebPlaybackState | null) => void,
  ): boolean;
  public addListener(event: string, listener: (payload: never) => void): boolean {
    const existing = this.handlers.get(event) ?? [];
    existing.push(listener as (payload: unknown) => void);
    this.handlers.set(event, existing);
    return true;
  }

  public removeListener(event: string): boolean {
    return this.handlers.delete(event);
  }

  public emit(event: string, payload: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) {
      handler(payload);
    }
  }
}

describe("isWebPlaybackSdkSupported", () => {
  it("returns true for desktop browsers with EME support", () => {
    expect(
      isWebPlaybackSdkSupported({
        hasWindow: true,
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0.0.0",
        maxTouchPoints: 0,
        hasEme: true,
      }),
    ).toBe(true);
  });

  it("returns false on mobile browsers, iPadOS desktop UA, or without EME", () => {
    expect(
      isWebPlaybackSdkSupported({
        hasWindow: true,
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
        maxTouchPoints: 5,
        hasEme: true,
      }),
    ).toBe(false);

    expect(
      isWebPlaybackSdkSupported({
        hasWindow: true,
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        maxTouchPoints: 5,
        hasEme: true,
      }),
    ).toBe(false);

    expect(
      isWebPlaybackSdkSupported({
        hasWindow: true,
        userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0",
        maxTouchPoints: 0,
        hasEme: false,
      }),
    ).toBe(false);
  });
});

describe("makeSpotifyWebPlayer", () => {
  it("connects lazily, coalesces concurrent connects, tracks playback state, and disconnects cleanly", async () => {
    const created: Array<FakeSdkPlayer> = [];
    let loadCalls = 0;
    const loadSdk = async (): Promise<SpotifySdkNamespace> => {
      loadCalls += 1;
      return {
        Player: class extends FakeSdkPlayer {
          public constructor(init: SpotifySdkPlayerInit) {
            super(init);
            created.push(this);
            queueMicrotask(() => {
              this.emit("ready", { device_id: "browser-device-1" });
            });
          }
        },
      };
    };

    const snapshots: Array<SpotifyWebPlayerSnapshot> = [];
    const controller = makeSpotifyWebPlayer({
      name: "Goosebumps FM",
      getOAuthToken: () => Effect.succeed("access-token-1"),
      isSupported: () => true,
      loadSdk,
      onStateChange: (snapshot) => snapshots.push(snapshot),
    });

    expect(loadCalls).toBe(0);

    const [first, second] = await Promise.all([
      Effect.runPromise(controller.connect()),
      Effect.runPromise(controller.connect()),
    ]);

    const player = created[0];
    expect(first).toBe("browser-device-1");
    expect(second).toBe("browser-device-1");
    expect(loadCalls).toBe(1);
    expect(player?.activated).toBe(true);

    const tokenPromise = new Promise<string>((resolve) => {
      player?.init.getOAuthToken(resolve);
    });
    expect(await tokenPromise).toBe("access-token-1");

    player?.emit("player_state_changed", {
      paused: false,
      position: 12000,
      duration: 210000,
      track_window: {
        current_track: {
          id: "track-1",
          uri: "spotify:track:track-1",
          name: "Blue in Green",
          duration_ms: 210000,
          artists: [{ name: "Miles Davis" }],
          album: { name: "Kind of Blue", images: [{ url: "https://example.com/cover.jpg" }] },
        },
      },
    });

    expect(controller.getSnapshot()).toMatchObject({
      status: "ready",
      deviceId: "browser-device-1",
      paused: false,
      positionMs: 12000,
      durationMs: 210000,
      track: { name: "Blue in Green" },
    });

    await Effect.runPromise(controller.pause());
    expect(player?.paused).toBe(true);

    await Effect.runPromise(controller.disconnect());
    expect(player?.disconnected).toBe(true);
    expect(controller.getSnapshot().status).toBe("disconnected");
    expect(controller.getSnapshot().deviceId).toBeNull();
    expect(snapshots.length).toBeGreaterThanOrEqual(3);
  });

  it("fails immediately with unsupported reason when browser lacks EME", async () => {
    let loadCalls = 0;
    const controller = makeSpotifyWebPlayer({
      name: "Goosebumps FM",
      getOAuthToken: () => Effect.succeed("token"),
      isSupported: () => false,
      loadSdk: async () => {
        loadCalls += 1;
        return { Player: FakeSdkPlayer };
      },
    });

    const error = await Effect.runPromise(Effect.flip(controller.connect()));
    expect(error._tag).toBe("SpotifyWebPlayerError");
    expect(error.reason).toBe("unsupported");
    expect(loadCalls).toBe(0);
  });

  it("surfaces account errors (non-Premium) and cleans up the failed player", async () => {
    const created: Array<FakeSdkPlayer> = [];
    const controller = makeSpotifyWebPlayer({
      name: "Goosebumps FM",
      getOAuthToken: () => Effect.succeed("token"),
      isSupported: () => true,
      loadSdk: async () => ({
        Player: class extends FakeSdkPlayer {
          public constructor(init: SpotifySdkPlayerInit) {
            super(init);
            created.push(this);
            queueMicrotask(() => {
              this.emit("account_error", { message: "Spotify Premium required" });
            });
          }
        },
      }),
    });

    const error = await Effect.runPromise(Effect.flip(controller.connect()));
    expect(error.reason).toBe("account");
    expect(error.message).toBe("Spotify Premium required");
    expect(created[0]?.disconnected).toBe(true);
  });

  it("disconnects automatically when acquired in a Scope", async () => {
    const created: Array<FakeSdkPlayer> = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const controller = yield* acquireSpotifyWebPlayer({
            name: "Scoped Player",
            getOAuthToken: () => Effect.succeed("token"),
            isSupported: () => true,
            loadSdk: async () => ({
              Player: class extends FakeSdkPlayer {
                public constructor(init: SpotifySdkPlayerInit) {
                  super(init);
                  created.push(this);
                  queueMicrotask(() => {
                    this.emit("ready", { device_id: "scoped-device" });
                  });
                }
              },
            }),
          });
          const id = yield* controller.connect();
          expect(id).toBe("scoped-device");
        }),
      ),
    );

    expect(created[0]?.disconnected).toBe(true);
  });
});
