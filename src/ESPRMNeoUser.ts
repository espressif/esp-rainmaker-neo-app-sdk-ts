/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */

import { StorageKeys, TokenErrorCodes } from "./utils/constants";
import { UserTokensData } from "./types/input";
import type { EventCallbacks } from "./types/discovery";
import { ESPRMNeoStorage } from "./services/ESPRMNeoStorage/ESPRMNeoStorage";
import { isTokenExpired } from "./services/ESPRMNeoHelpers/CheckTokenExpiry";
import {
  LoginMethod,
  type LoginMethodValue,
} from "./services/ESPRMNeoHelpers/LoginMethod";
import { getSessionProvider } from "./services/ESPRMNeoHelpers/SessionProvider";
import { emitSessionEnded } from "./services/SessionEndedBus";
import { clearTokens, failSafe } from "./utils/userUtils";
import { ESPTokenError } from "./utils/error/ESPTokenError";
import { tokenErrorMessages } from "./utils/error/errorMessages";
import { Logger } from "./utils/logger";

const logger = new Logger("ESPRMNeoUser");

/**
 * Represents an authenticated user in the ESP Rainmaker Neo system.
 * Provides methods for user operations, device management, group management,
 * and MQTT-based real-time communication.
 *
 */
export class ESPRMNeoUser {
  /** Registered event subscriber callbacks, keyed by event (see {@link subscribe}). */
  eventCallbacks: EventCallbacks = {};

  /**
   * Per-event teardown handles for backing sources started by {@link subscribe}
   * (LAN discovery, node-updates bus, custom discovery). Kept so
   * {@link unsubscribe} / {@link removeAllCallbacks} can stop them.
   */
  eventTeardowns: Record<string, { stop(): void }> = {};

  /**
   * The refresh {@link extendSession} is running, shared by every caller that
   * arrives before it finishes.
   */
  private static sessionRefreshPromise: Promise<void> | null = null;

  /** Refresh token sent by the last refresh {@link extendSession} started. */
  private static lastSentRefreshToken: string | null = null;

  /**
   * Stores the tokens and how the user signed in. {@link extendSession} and
   * `logout()` read the sign-in method to pick their server calls.
   *
   * @param tokens - Access, id, and refresh tokens.
   * @param loginMethod - How the user signed in. Defaults to password.
   */
  constructor(
    tokens: UserTokensData,
    loginMethod: LoginMethodValue = LoginMethod.PASSWORD
  ) {
    void ESPRMNeoUser.saveTokens(tokens, loginMethod);

    logger.debug("User initialized", { loginMethod });
  }

  /**
   * Stores access, id, and refresh tokens, plus the login-method marker when
   * `loginMethod` is given. All writes start at once.
   */
  private static async saveTokens(
    tokens: UserTokensData,
    loginMethod?: LoginMethodValue
  ): Promise<void> {
    const writes = [
      ESPRMNeoStorage.setItem(StorageKeys.ACCESSTOKEN, tokens.accessToken),
      ESPRMNeoStorage.setItem(StorageKeys.IDTOKEN, tokens.idToken),
      ESPRMNeoStorage.setItem(StorageKeys.REFRESHTOKEN, tokens.refreshToken),
    ];
    if (loginMethod) {
      writes.push(
        ESPRMNeoStorage.setItem(StorageKeys.LOGIN_METHOD, loginMethod)
      );
    }
    await Promise.all(writes);
  }

  /** Reads a token from storage, throwing when the user is not logged in. */
  private static async requireToken(
    storageKey: string,
    missingCode: keyof typeof tokenErrorMessages
  ): Promise<string> {
    const token = await ESPRMNeoStorage.getItem(storageKey);
    if (!token) {
      throw new ESPTokenError(missingCode);
    }
    return token;
  }

  /** True when the JWT is expired or cannot be decoded. */
  private static needsRefresh(token: string): boolean {
    try {
      return isTokenExpired(token);
    } catch {
      return true;
    }
  }

  /**
   * Refreshes the tokens with the stored refresh token.
   * @throws {ESPTokenError} MISSING_REFRESH_TOKEN or EXTEND_SESSION_FAILED.
   */
  private static async refreshSession(): Promise<void> {
    const refreshToken = await ESPRMNeoUser.requireToken(
      StorageKeys.REFRESHTOKEN,
      TokenErrorCodes.MISSING_REFRESH_TOKEN
    );
    try {
      await ESPRMNeoUser.extendSession(refreshToken);
    } catch {
      throw new ESPTokenError(TokenErrorCodes.EXTEND_SESSION_FAILED);
    }
  }

  /**
   * Returns a stored access/id token, refreshing the session first when expired.
   * Mirrors classic RainMaker `ESPRMUser.getAccessToken()` mid-session refresh.
   */
  private static async getValidToken(
    storageKey: string,
    missingCode: keyof typeof tokenErrorMessages
  ): Promise<string> {
    const token = await ESPRMNeoUser.requireToken(storageKey, missingCode);
    if (!ESPRMNeoUser.needsRefresh(token)) {
      return token;
    }

    logger.debug("Token expired; refreshing session");
    await ESPRMNeoUser.refreshSession();
    return ESPRMNeoUser.requireToken(storageKey, missingCode);
  }

  /**
   * Returns a valid Cognito access token from storage.
   * Refreshes the session when the stored access token is expired.
   *
   * @throws {ESPTokenError} When no access/refresh token is stored, or refresh fails.
   */
  public async getAccessToken(): Promise<string> {
    return ESPRMNeoUser.getValidToken(
      StorageKeys.ACCESSTOKEN,
      TokenErrorCodes.MISSING_ACCESS_TOKEN
    );
  }

  /**
   * Returns a valid Cognito ID token from storage.
   * Refreshes the session when the stored ID token is expired.
   *
   * @throws {ESPTokenError} When no ID/refresh token is stored, or refresh fails.
   */
  public async getIdToken(): Promise<string> {
    return ESPRMNeoUser.getValidToken(
      StorageKeys.IDTOKEN,
      TokenErrorCodes.MISSING_ID_TOKEN
    );
  }

  /**
   * Returns the current Cognito refresh token from storage.
   * @throws {ESPTokenError} When no refresh token is stored (not logged in).
   */
  public async getRefreshToken(): Promise<string> {
    return ESPRMNeoUser.requireToken(
      StorageKeys.REFRESHTOKEN,
      TokenErrorCodes.MISSING_REFRESH_TOKEN
    );
  }

  /**
   * Extends the current session using a refresh token.
   *
   * Users who signed in with `loginWithOauth()` refresh at
   * `oauthConfig.tokenUrl`; password users at `/v1/user/auth/token/refresh`.
   *
   * Only one refresh runs at a time. A call made while one is running waits
   * for it and gets its result instead of sending the refresh token again.
   * A call with a refresh token that was already sent and has since been
   * replaced in storage returns without a request.
   *
   * When the server refuses the refresh token, the stored tokens and AWS
   * credentials are cleared, `ESPRMNeoEventType.sessionEnded` fires with
   * `"refreshRejected"`, and the error is thrown. A network failure or a
   * server error keeps the tokens, so a later call can try again.
   *
   * @param refreshToken - Refresh token of the current session.
   */
  public static async extendSession(refreshToken: string): Promise<void> {
    if (ESPRMNeoUser.sessionRefreshPromise) {
      return ESPRMNeoUser.sessionRefreshPromise;
    }

    ESPRMNeoUser.sessionRefreshPromise = ESPRMNeoUser.refreshTokens(
      refreshToken
    ).finally(() => {
      ESPRMNeoUser.sessionRefreshPromise = null;
    });

    return ESPRMNeoUser.sessionRefreshPromise;
  }

  /** Calls the refresh endpoint for the sign-in method and stores the tokens. */
  private static async refreshTokens(refreshToken: string): Promise<void> {
    if (refreshToken === ESPRMNeoUser.lastSentRefreshToken) {
      const stored = await ESPRMNeoStorage.getItem(StorageKeys.REFRESHTOKEN);
      if (stored && stored !== refreshToken) {
        logger.debug("Refresh token already replaced; skipping refresh");
        return;
      }
    }
    ESPRMNeoUser.lastSentRefreshToken = refreshToken;

    const provider = await getSessionProvider();
    let tokens: UserTokensData;
    try {
      tokens = await provider.refresh(refreshToken);
    } catch (error) {
      if (provider.isRefreshRejected(error)) {
        await ESPRMNeoUser.endRejectedSession(refreshToken);
      }
      throw error;
    }
    await ESPRMNeoUser.saveTokens(tokens);
  }

  /**
   * Clears the tokens and AWS credentials of a session whose refresh token the
   * server refused, then fires `ESPRMNeoEventType.sessionEnded`. Does nothing
   * when storage already holds another refresh token (a newer sign-in).
   *
   * @param refusedToken - The refresh token the server refused.
   */
  private static async endRejectedSession(refusedToken: string): Promise<void> {
    const stored = await ESPRMNeoStorage.getItem(StorageKeys.REFRESHTOKEN);
    if (stored !== refusedToken) {
      logger.debug(
        "Refused refresh token is no longer stored; keeping session"
      );
      return;
    }
    logger.debug("Refresh token refused; clearing the session");
    await failSafe("clearTokens", clearTokens);
    await failSafe("clearAwsCredentials", () =>
      ESPRMNeoStorage.clearTemporaryCredentials()
    );
    emitSessionEnded({ reason: "refreshRejected" });
  }
}
