import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SynchronizedRef from "effect/SynchronizedRef";
import * as Option from "effect/Option";
import {
  SpotifyConfigurationError,
  SpotifyReauthorizationRequired,
  type SpotifyStorageError,
  type SpotifyRequestError,
} from "../errors/SpotifyError";
import { SpotifyTokenStore, type SpotifyUserTokens } from "./SpotifyTokenStore";
import type {
  GetRefreshableUserTokensResponse,
  GetRefreshedAccessTokenResponse,
  GetTemporaryAppTokensResponse,
} from "../model/SpotifyAuthorization";
import { SpotifySessionConfig, type SpotifyCredentials } from "./SpotifyConfig";
import { SpotifyAuth } from "./SpotifyAuth";

type SpotifyAuthService = SpotifyAuth["Service"];
export type SpotifySessionService = SpotifySession["Service"];

interface SpotifySessionState {
  readonly restore?: boolean;
  readonly accessToken: string;
  readonly accessTokenExpiresAt?: number;
  readonly refreshToken?: string;
  readonly temporaryAppTokens?: GetTemporaryAppTokensResponse;
  readonly temporaryAppTokenExpiresAt?: number;
}

const initialState = (credentials: SpotifyCredentials): SpotifySessionState => ({
  accessToken: credentials.accessToken ?? "",
  ...(credentials.accessTokenExpiresAt === undefined
    ? null
    : { accessTokenExpiresAt: credentials.accessTokenExpiresAt }),
  ...(credentials.refreshToken === undefined ? null : { refreshToken: credentials.refreshToken }),
});

const hasUnexpiredToken = (now: number, expiresAt: number | undefined, token: string): boolean =>
  token.length > 0 && (expiresAt === undefined || now < expiresAt);

const expiresAtFromNow = (now: number, expiresInSeconds: number): number =>
  now + expiresInSeconds * 1000;

const getCurrentTimeMillis = (): Effect.Effect<number> =>
  Clock.clockWith((clock) => Effect.sync(() => clock.currentTimeMillisUnsafe()));

const createSpotifySession = (
  credentials: SpotifyCredentials,
  store?: SpotifyTokenStore["Service"],
) => {
  const stateRef = SynchronizedRef.makeUnsafe<SpotifySessionState>({
    ...initialState(credentials),
    restore: !!store,
  });

  const userTokens = (
    now: number,
    tokens: GetRefreshedAccessTokenResponse,
    previous: string,
  ): SpotifyUserTokens => ({
    accessToken: tokens.access_token,
    accessTokenExpiresAt: expiresAtFromNow(now, tokens.expires_in),
    refreshToken: tokens.refresh_token ?? previous,
    ...(tokens.scope === undefined ? null : { scope: tokens.scope }),
  });
  const install = (tokens: GetRefreshedAccessTokenResponse, previous: string) =>
    SynchronizedRef.updateEffect(stateRef, (state) =>
      Effect.gen(function* () {
        const next = userTokens(yield* getCurrentTimeMillis(), tokens, previous);
        if (store) yield* store.save(next);
        return { ...state, ...next, restore: false };
      }),
    );

  const setAccessTokenState = (accessToken: string): Effect.Effect<void> =>
    SynchronizedRef.modify(stateRef, (state) => [
      undefined,
      {
        ...state,
        restore: false,
        accessToken,
        ...(state.refreshToken === undefined ? null : { refreshToken: state.refreshToken }),
        ...(state.temporaryAppTokens === undefined
          ? null
          : { temporaryAppTokens: state.temporaryAppTokens }),
        ...(state.temporaryAppTokenExpiresAt === undefined
          ? null
          : { temporaryAppTokenExpiresAt: state.temporaryAppTokenExpiresAt }),
      },
    ]);

  const invalidateAccessToken = (rejected?: string): Effect.Effect<void> =>
    SynchronizedRef.modify(stateRef, (state) => [
      undefined,
      rejected !== undefined && state.accessToken !== rejected
        ? state
        : {
            ...(state.refreshToken === undefined ? null : { refreshToken: state.refreshToken }),
            ...(state.temporaryAppTokens === undefined
              ? null
              : { temporaryAppTokens: state.temporaryAppTokens }),
            ...(state.temporaryAppTokenExpiresAt === undefined
              ? null
              : { temporaryAppTokenExpiresAt: state.temporaryAppTokenExpiresAt }),
            accessToken: "",
          },
    ]);

  return {
    getAccessToken: ({
      auth,
      canUseClientCredentials,
    }: {
      readonly auth: SpotifyAuthService;
      readonly canUseClientCredentials: boolean;
    }) =>
      SynchronizedRef.modifyEffect(stateRef, (current) =>
        Effect.gen(function* () {
          let state = current;
          if (store && current.restore) {
            const stored = yield* store.load;
            state = Option.isSome(stored) ? initialState(stored.value) : initialState(credentials);
          }
          const now = yield* getCurrentTimeMillis();

          if (hasUnexpiredToken(now, state.accessTokenExpiresAt, state.accessToken)) {
            return [state.accessToken, state] as const;
          }

          if (state.refreshToken !== undefined && state.refreshToken.length > 0) {
            const refreshed = yield* auth.getRefreshedAccessToken(state.refreshToken).pipe(
              Effect.catchTag(
                "SpotifyHttpError",
                (error): Effect.Effect<never, SpotifyRequestError> => {
                  const body = error.body;
                  if (
                    typeof body === "object" &&
                    body !== null &&
                    "error" in body &&
                    body.error === "invalid_grant"
                  ) {
                    return Effect.fail(new SpotifyReauthorizationRequired());
                  }
                  return Effect.fail(error);
                },
              ),
            );
            const next = userTokens(now, refreshed, state.refreshToken);
            if (store) yield* Effect.uninterruptible(store.save(next));
            const nextState = { ...state, ...next };

            return [refreshed.access_token, nextState] as const;
          }

          if (canUseClientCredentials) {
            if (
              state.temporaryAppTokens !== undefined &&
              state.temporaryAppTokenExpiresAt !== undefined &&
              now < state.temporaryAppTokenExpiresAt
            ) {
              return [state.temporaryAppTokens.access_token, state] as const;
            }

            const tokens = yield* auth.getTemporaryAppTokens();
            const nextState: SpotifySessionState = {
              ...state,
              temporaryAppTokens: tokens,
              temporaryAppTokenExpiresAt: expiresAtFromNow(now, tokens.expires_in),
            };

            return [tokens.access_token, nextState] as const;
          }

          return yield* new SpotifyConfigurationError({
            message: "Provide an access token or configure clientId and clientSecret",
          });
        }),
      ),
    getTemporaryAppTokens: (auth: SpotifyAuthService) =>
      SynchronizedRef.modifyEffect(stateRef, (state) =>
        Effect.gen(function* () {
          const now = yield* getCurrentTimeMillis();

          if (
            state.temporaryAppTokens !== undefined &&
            state.temporaryAppTokenExpiresAt !== undefined &&
            now < state.temporaryAppTokenExpiresAt
          ) {
            return [state.temporaryAppTokens, state] as const;
          }

          const tokens = yield* auth.getTemporaryAppTokens();
          const nextState: SpotifySessionState = {
            ...state,
            temporaryAppTokens: tokens,
            temporaryAppTokenExpiresAt: expiresAtFromNow(now, tokens.expires_in),
          };

          return [tokens, nextState] as const;
        }),
      ),
    setAccessToken: setAccessTokenState,
    invalidateAccessToken,
    clear: () =>
      SynchronizedRef.updateEffect(stateRef, () =>
        Effect.as(store?.clear ?? Effect.void, initialState({})),
      ),
    setRefreshableUserTokens: (tokens: GetRefreshableUserTokensResponse) =>
      install(tokens, tokens.refresh_token),
    updateRefreshedAccessToken: (refreshToken: string, tokens: GetRefreshedAccessTokenResponse) =>
      install(tokens, refreshToken),
    getStoredAccessToken: () => SynchronizedRef.getUnsafe(stateRef).accessToken,
    getStoredAccessTokenExpiresAt: () => SynchronizedRef.getUnsafe(stateRef).accessTokenExpiresAt,
    getStoredRefreshToken: () => SynchronizedRef.getUnsafe(stateRef).refreshToken,
  };
};

export class SpotifySession extends Context.Service<
  SpotifySession,
  {
    readonly getAccessToken: (options: {
      readonly auth: SpotifyAuthService;
      readonly canUseClientCredentials: boolean;
    }) => Effect.Effect<string, SpotifyRequestError>;
    readonly getTemporaryAppTokens: (
      auth: SpotifyAuthService,
    ) => Effect.Effect<GetTemporaryAppTokensResponse, SpotifyRequestError>;
    readonly setAccessToken: (accessToken: string) => Effect.Effect<void>;
    readonly invalidateAccessToken: (rejected?: string) => Effect.Effect<void>;
    readonly clear: () => Effect.Effect<void, SpotifyStorageError>;
    readonly setRefreshableUserTokens: (
      tokens: GetRefreshableUserTokensResponse,
    ) => Effect.Effect<void, SpotifyStorageError>;
    readonly updateRefreshedAccessToken: (
      refreshToken: string,
      tokens: GetRefreshedAccessTokenResponse,
    ) => Effect.Effect<void, SpotifyStorageError>;
    readonly getStoredAccessToken: () => string;
    readonly getStoredAccessTokenExpiresAt: () => number | undefined;
    readonly getStoredRefreshToken: () => string | undefined;
  }
>()("spotify-effect/SpotifySession") {
  static readonly make = Effect.gen(function* () {
    const credentials = yield* SpotifySessionConfig;

    return createSpotifySession(
      credentials,
      Option.getOrUndefined(yield* Effect.serviceOption(SpotifyTokenStore)),
    );
  });

  static readonly layer = Layer.effect(this, this.make);
}
