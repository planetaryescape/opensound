import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type { SpotifyRequestError } from "@spotify-effect/core";

export const SPOTIFY_WEB_PLAYBACK_SDK_URL = "https://sdk.scdn.co/spotify-player.js";

export type SpotifyWebPlayerErrorReason =
  | "unsupported"
  | "script_load"
  | "initialization"
  | "authentication"
  | "account"
  | "playback"
  | "timeout"
  | "connect_failed";

export class SpotifyWebPlayerError extends Data.TaggedError("SpotifyWebPlayerError")<{
  readonly reason: SpotifyWebPlayerErrorReason;
  readonly message: string;
}> {}

export interface SpotifyWebPlaybackArtist {
  readonly name: string;
  readonly uri?: string;
}

export interface SpotifyWebPlaybackImage {
  readonly url: string;
}

export interface SpotifyWebPlaybackAlbum {
  readonly name: string;
  readonly uri?: string;
  readonly images: ReadonlyArray<SpotifyWebPlaybackImage>;
}

export interface SpotifyWebPlaybackTrack {
  readonly id: string | null;
  readonly uri: string;
  readonly name: string;
  readonly duration_ms: number;
  readonly artists: ReadonlyArray<SpotifyWebPlaybackArtist>;
  readonly album: SpotifyWebPlaybackAlbum;
}

export interface SpotifyWebPlaybackState {
  readonly paused: boolean;
  readonly position: number;
  readonly duration: number;
  readonly track_window: {
    readonly current_track: SpotifyWebPlaybackTrack | null;
  };
}

export interface SpotifySdkPlayerInit {
  readonly name: string;
  readonly getOAuthToken: (callback: (token: string) => void) => void;
  readonly volume?: number;
  readonly enableMediaSession?: boolean;
}

export interface SpotifySdkDeviceEvent {
  readonly device_id: string;
}

export interface SpotifySdkErrorEvent {
  readonly message: string;
}

export interface SpotifySdkPlayer {
  connect(): Promise<boolean>;
  disconnect(): void;
  activateElement?(): Promise<void>;
  togglePlay(): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  nextTrack(): Promise<void>;
  previousTrack(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  setVolume(volume: number): Promise<void>;
  getCurrentState(): Promise<SpotifyWebPlaybackState | null>;
  addListener(
    event: "ready" | "not_ready",
    listener: (payload: SpotifySdkDeviceEvent) => void,
  ): boolean;
  addListener(
    event: "initialization_error" | "authentication_error" | "account_error" | "playback_error",
    listener: (payload: SpotifySdkErrorEvent) => void,
  ): boolean;
  addListener(
    event: "player_state_changed",
    listener: (state: SpotifyWebPlaybackState | null) => void,
  ): boolean;
  removeListener(event: string): boolean;
}

export interface SpotifySdkNamespace {
  readonly Player: new (options: SpotifySdkPlayerInit) => SpotifySdkPlayer;
}

export type SpotifyWebPlayerStatus = "idle" | "connecting" | "ready" | "not_ready" | "disconnected";

export interface SpotifyWebPlayerSnapshot {
  readonly status: SpotifyWebPlayerStatus;
  readonly deviceId: string | null;
  readonly paused: boolean;
  readonly track: SpotifyWebPlaybackTrack | null;
  readonly positionMs: number;
  readonly durationMs: number;
}

export interface SpotifyWebPlayerOptions {
  readonly name: string;
  readonly getOAuthToken: () => Effect.Effect<string, SpotifyRequestError>;
  readonly volume?: number;
  readonly enableMediaSession?: boolean;
  readonly connectTimeoutMs?: number;
  readonly loadSdk?: () => Promise<SpotifySdkNamespace>;
  readonly isSupported?: () => boolean;
  readonly onStateChange?: (snapshot: SpotifyWebPlayerSnapshot) => void;
}

export interface SpotifyWebPlayerController {
  readonly isSupported: () => boolean;
  readonly getSnapshot: () => SpotifyWebPlayerSnapshot;
  readonly subscribe: (listener: (snapshot: SpotifyWebPlayerSnapshot) => void) => () => void;
  readonly connect: () => Effect.Effect<string, SpotifyWebPlayerError>;
  readonly activateElement: () => Effect.Effect<void>;
  readonly pause: () => Effect.Effect<void, SpotifyWebPlayerError>;
  readonly resume: () => Effect.Effect<void, SpotifyWebPlayerError>;
  readonly togglePlay: () => Effect.Effect<void, SpotifyWebPlayerError>;
  readonly nextTrack: () => Effect.Effect<void, SpotifyWebPlayerError>;
  readonly previousTrack: () => Effect.Effect<void, SpotifyWebPlayerError>;
  readonly disconnect: () => Effect.Effect<void>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isSpotifySdkNamespace = (value: unknown): value is SpotifySdkNamespace =>
  isRecord(value) && typeof value.Player === "function";

const isMobileUserAgent = (userAgent: string, maxTouchPoints: number): boolean => {
  if (/(iPhone|iPod|iPad|Android)/i.test(userAgent)) {
    return true;
  }

  return /Macintosh/i.test(userAgent) && maxTouchPoints > 1;
};

export interface WebPlaybackSupportEnvironment {
  readonly hasWindow?: boolean;
  readonly userAgent?: string;
  readonly maxTouchPoints?: number;
  readonly hasEme?: boolean;
}

export const isWebPlaybackSdkSupported = (env?: WebPlaybackSupportEnvironment): boolean => {
  const hasWindow = env?.hasWindow ?? typeof window !== "undefined";
  if (!hasWindow) {
    return false;
  }

  const nav = typeof navigator === "undefined" ? undefined : navigator;
  const userAgent = env?.userAgent ?? nav?.userAgent ?? "";
  const maxTouchPoints = env?.maxTouchPoints ?? nav?.maxTouchPoints ?? 0;

  if (isMobileUserAgent(userAgent, maxTouchPoints)) {
    return false;
  }

  const hasEme =
    env?.hasEme ??
    (nav !== undefined && typeof Reflect.get(nav, "requestMediaKeySystemAccess") === "function");

  return hasEme;
};

let pendingSdkLoad: Promise<SpotifySdkNamespace> | null = null;

export const loadSpotifyWebPlaybackSdk = (timeoutMs = 15_000): Promise<SpotifySdkNamespace> => {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(
      new SpotifyWebPlayerError({
        reason: "unsupported",
        message: "Spotify Web Playback SDK requires a browser environment.",
      }),
    );
  }

  const existing = Reflect.get(window, "Spotify");
  if (isSpotifySdkNamespace(existing)) {
    return Promise.resolve(existing);
  }

  if (pendingSdkLoad !== null) {
    return pendingSdkLoad;
  }

  const promise = new Promise<SpotifySdkNamespace>((resolve, reject) => {
    let settled = false;

    const finish = (
      outcome:
        | { readonly ok: true; readonly sdk: SpotifySdkNamespace }
        | { readonly ok: false; readonly error: SpotifyWebPlayerError },
    ) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (outcome.ok) {
        resolve(outcome.sdk);
      } else {
        pendingSdkLoad = null;
        reject(outcome.error);
      }
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        error: new SpotifyWebPlayerError({
          reason: "timeout",
          message: "Timed out loading the Spotify Web Playback SDK.",
        }),
      });
    }, timeoutMs);

    const previousReady = Reflect.get(window, "onSpotifyWebPlaybackSDKReady");

    Reflect.set(window, "onSpotifyWebPlaybackSDKReady", () => {
      if (typeof previousReady === "function") {
        previousReady();
      }

      const loaded = Reflect.get(window, "Spotify");
      if (isSpotifySdkNamespace(loaded)) {
        finish({ ok: true, sdk: loaded });
      } else {
        finish({
          ok: false,
          error: new SpotifyWebPlayerError({
            reason: "script_load",
            message: "Spotify Web Playback SDK loaded without exposing Spotify.Player.",
          }),
        });
      }
    });

    const existingScript = document.querySelector(`script[src="${SPOTIFY_WEB_PLAYBACK_SDK_URL}"]`);
    if (existingScript === null) {
      const script = document.createElement("script");
      script.src = SPOTIFY_WEB_PLAYBACK_SDK_URL;
      script.async = true;
      script.onerror = () => {
        finish({
          ok: false,
          error: new SpotifyWebPlayerError({
            reason: "script_load",
            message: "Could not download the Spotify Web Playback SDK.",
          }),
        });
      };
      document.head.appendChild(script);
    }
  });

  pendingSdkLoad = promise;
  return promise;
};

const initialSnapshot: SpotifyWebPlayerSnapshot = {
  status: "idle",
  deviceId: null,
  paused: true,
  track: null,
  positionMs: 0,
  durationMs: 0,
};

const playerErrorFromUnknown = (
  reason: SpotifyWebPlayerErrorReason,
  fallback: string,
  cause: unknown,
): SpotifyWebPlayerError => {
  if (cause instanceof SpotifyWebPlayerError) {
    return cause;
  }

  return new SpotifyWebPlayerError({
    reason,
    message: cause instanceof Error && cause.message.length > 0 ? cause.message : fallback,
  });
};

export const makeSpotifyWebPlayer = (
  options: SpotifyWebPlayerOptions,
): SpotifyWebPlayerController => {
  const timeoutMs = options.connectTimeoutMs ?? 15_000;
  const checkSupported = options.isSupported ?? (() => isWebPlaybackSdkSupported());
  const loadSdk = options.loadSdk ?? (() => loadSpotifyWebPlaybackSdk(timeoutMs));
  const listeners = new Set<(snapshot: SpotifyWebPlayerSnapshot) => void>();

  if (options.onStateChange !== undefined) {
    listeners.add(options.onStateChange);
  }

  let snapshot: SpotifyWebPlayerSnapshot = initialSnapshot;
  let player: SpotifySdkPlayer | null = null;
  let connecting: Promise<string> | null = null;

  const updateSnapshot = (next: SpotifyWebPlayerSnapshot) => {
    snapshot = next;
    for (const listener of listeners) {
      listener(snapshot);
    }
  };

  const teardownPlayer = (status: SpotifyWebPlayerStatus) => {
    const activePlayer = player;
    player = null;
    connecting = null;

    if (activePlayer !== null) {
      for (const event of [
        "ready",
        "not_ready",
        "player_state_changed",
        "initialization_error",
        "authentication_error",
        "account_error",
        "playback_error",
      ]) {
        activePlayer.removeListener(event);
      }
      activePlayer.disconnect();
    }

    updateSnapshot({
      ...initialSnapshot,
      status,
    });
  };

  const runPlayerCommand = (
    fallbackMessage: string,
    command: (activePlayer: SpotifySdkPlayer) => Promise<void>,
  ): Effect.Effect<void, SpotifyWebPlayerError> =>
    Effect.suspend(() => {
      const activePlayer = player;
      if (activePlayer === null) {
        return Effect.fail(
          new SpotifyWebPlayerError({
            reason: "playback",
            message: "Browser Spotify player is not connected.",
          }),
        );
      }

      return Effect.tryPromise({
        try: () => command(activePlayer),
        catch: (cause) => playerErrorFromUnknown("playback", fallbackMessage, cause),
      });
    });

  const connectInternal = async (): Promise<string> => {
    if (!checkSupported()) {
      throw new SpotifyWebPlayerError({
        reason: "unsupported",
        message: "This browser does not support Spotify Web Playback.",
      });
    }

    updateSnapshot({ ...snapshot, status: "connecting" });

    let sdk: SpotifySdkNamespace;
    try {
      sdk = await loadSdk();
    } catch (cause) {
      updateSnapshot({ ...initialSnapshot, status: "disconnected" });
      throw playerErrorFromUnknown(
        "script_load",
        "Could not load the Spotify Web Playback SDK.",
        cause,
      );
    }

    const instance = new sdk.Player({
      name: options.name,
      ...(options.volume === undefined ? null : { volume: options.volume }),
      ...(options.enableMediaSession === undefined
        ? null
        : { enableMediaSession: options.enableMediaSession }),
      getOAuthToken: (callback) => {
        void Effect.runPromise(options.getOAuthToken()).then(
          (token) => callback(token),
          () => callback(""),
        );
      },
    });

    player = instance;

    return await new Promise<string>((resolve, reject) => {
      let settled = false;

      const failConnect = (error: SpotifyWebPlayerError) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (player === instance) {
          teardownPlayer("disconnected");
        }
        reject(error);
      };

      const succeedConnect = (deviceId: string) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(deviceId);
      };

      const timer = setTimeout(() => {
        failConnect(
          new SpotifyWebPlayerError({
            reason: "timeout",
            message: "Timed out waiting for the browser Spotify player to become ready.",
          }),
        );
      }, timeoutMs);

      instance.addListener("ready", ({ device_id }) => {
        if (player !== instance) {
          return;
        }
        updateSnapshot({
          ...snapshot,
          status: "ready",
          deviceId: device_id,
        });
        succeedConnect(device_id);
      });

      instance.addListener("not_ready", () => {
        if (player !== instance) {
          return;
        }
        updateSnapshot({
          ...snapshot,
          status: "not_ready",
          deviceId: null,
        });
      });

      instance.addListener("player_state_changed", (state) => {
        if (player !== instance) {
          return;
        }
        if (state === null) {
          updateSnapshot({
            ...snapshot,
            paused: true,
            track: null,
            positionMs: 0,
            durationMs: 0,
          });
          return;
        }

        updateSnapshot({
          ...snapshot,
          paused: state.paused,
          track: state.track_window.current_track,
          positionMs: state.position,
          durationMs: state.duration,
        });
      });

      instance.addListener("initialization_error", ({ message }) => {
        failConnect(new SpotifyWebPlayerError({ reason: "initialization", message }));
      });

      instance.addListener("authentication_error", ({ message }) => {
        failConnect(new SpotifyWebPlayerError({ reason: "authentication", message }));
      });

      instance.addListener("account_error", ({ message }) => {
        failConnect(new SpotifyWebPlayerError({ reason: "account", message }));
      });

      instance.addListener("playback_error", ({ message }) => {
        if (!settled) {
          failConnect(new SpotifyWebPlayerError({ reason: "playback", message }));
        }
      });

      if (typeof instance.activateElement === "function") {
        void instance.activateElement().catch(() => undefined);
      }

      void instance.connect().then(
        (connected) => {
          if (!connected) {
            failConnect(
              new SpotifyWebPlayerError({
                reason: "connect_failed",
                message: "Spotify Web Playback could not connect.",
              }),
            );
          }
        },
        (cause) => {
          failConnect(
            playerErrorFromUnknown(
              "connect_failed",
              "Spotify Web Playback could not connect.",
              cause,
            ),
          );
        },
      );
    });
  };

  return {
    isSupported: checkSupported,
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connect: () =>
      Effect.suspend(() => {
        if (snapshot.status === "ready" && snapshot.deviceId !== null) {
          return Effect.succeed(snapshot.deviceId);
        }

        let pending = connecting;
        if (pending === null) {
          const next = connectInternal().finally(() => {
            if (connecting === next) {
              connecting = null;
            }
          });
          connecting = next;
          pending = next;
        }

        const inFlight = pending;
        return Effect.tryPromise({
          try: () => inFlight,
          catch: (cause) =>
            playerErrorFromUnknown(
              "connect_failed",
              "Spotify Web Playback could not connect.",
              cause,
            ),
        });
      }),
    activateElement: () =>
      Effect.promise(async () => {
        if (player !== null && typeof player.activateElement === "function") {
          await player.activateElement().catch(() => undefined);
        }
      }),
    pause: () => runPlayerCommand("Could not pause browser Spotify playback.", (p) => p.pause()),
    resume: () => runPlayerCommand("Could not resume browser Spotify playback.", (p) => p.resume()),
    togglePlay: () =>
      runPlayerCommand("Could not toggle browser Spotify playback.", (p) => p.togglePlay()),
    nextTrack: () => runPlayerCommand("Could not skip to the next track.", (p) => p.nextTrack()),
    previousTrack: () =>
      runPlayerCommand("Could not skip to the previous track.", (p) => p.previousTrack()),
    disconnect: () =>
      Effect.sync(() => {
        teardownPlayer("disconnected");
      }),
  };
};

export const acquireSpotifyWebPlayer = (
  options: SpotifyWebPlayerOptions,
): Effect.Effect<SpotifyWebPlayerController, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => makeSpotifyWebPlayer(options)),
    (controller) => controller.disconnect(),
  );
