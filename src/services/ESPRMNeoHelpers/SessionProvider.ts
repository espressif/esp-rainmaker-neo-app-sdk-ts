/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */

import { ESPRMNeoAuth } from "../../ESPRMNeoAuth";
import { ESPRMNeoBase } from "../../ESPRMNeoBase";
import { ESPRMNeoStorage } from "../ESPRMNeoStorage/ESPRMNeoStorage";
import { AuthErrorCodes, StorageKeys } from "../../utils/constants";
import { ESPAuthError } from "../../utils/error/ESPAuthError";
import { authErrorMessages } from "../../utils/error/errorMessages";
import { invalidateServerSession } from "../../utils/userUtils";
import type { ESPOAuthConfig } from "../../types/oauth";
import type { UserTokensData } from "../../types/input";
import {
  getStoredLoginMethod,
  LoginMethod,
  type LoginMethodValue,
} from "./LoginMethod";
import { refreshOAuthTokens, revokeOauthRefreshToken } from "./OAuthHelper";

/** The server calls that depend on how the user signed in. */
export interface SessionProvider {
  /** Exchanges the refresh token for new tokens. */
  refresh(refreshToken: string): Promise<UserTokensData>;
  /** Ends the session on the server. */
  endServerSession(): Promise<void>;
  /** `true` when `refresh` failed because the server refused the token. */
  isRefreshRejected(error: unknown): boolean;
}

/**
 * Returns the SDK's OAuth config.
 * @throws {ESPAuthError} OAUTH_NOT_CONFIGURED when none was configured.
 */
function requireOauthConfig(): ESPOAuthConfig {
  const oauthConfig = ESPRMNeoBase.getConfig().oauthConfig;
  if (!oauthConfig) {
    throw new ESPAuthError(
      AuthErrorCodes.OAUTH_NOT_CONFIGURED,
      authErrorMessages.OAUTH_NOT_CONFIGURED
    );
  }
  return oauthConfig;
}

/** Revokes the stored refresh token. Does nothing when none is stored. */
async function revokeStoredRefreshToken(): Promise<void> {
  const oauthConfig = requireOauthConfig();
  const refreshToken = await ESPRMNeoStorage.getItem(StorageKeys.REFRESHTOKEN);
  if (!refreshToken) return;
  await revokeOauthRefreshToken(refreshToken, oauthConfig);
}

/** HTTP status of `/v1/user/auth/token/refresh` for a refused refresh token. */
const PASSWORD_REFRESH_REJECTED_STATUS = 401;

/** `error` of the OAuth token endpoint for a refused refresh token (RFC 6749 §5.2). */
const OAUTH_REFRESH_REJECTED_ERROR = "invalid_grant";

/** `true` for a 401 from `/v1/user/auth/token/refresh`. */
function isPasswordRefreshRejected(error: unknown): boolean {
  return (
    (error as { status?: unknown } | null)?.status ===
    PASSWORD_REFRESH_REJECTED_STATUS
  );
}

/** `true` when the token endpoint answered `invalid_grant`. */
function isOauthRefreshRejected(error: unknown): boolean {
  if (!(error instanceof ESPAuthError)) return false;
  const reply = error.originalError as { error?: unknown } | undefined;
  return reply?.error === OAUTH_REFRESH_REJECTED_ERROR;
}

const sessionProviders: Record<LoginMethodValue, SessionProvider> = {
  [LoginMethod.PASSWORD]: {
    refresh: (refreshToken) => ESPRMNeoAuth.getRefreshedTokens(refreshToken),
    endServerSession: invalidateServerSession,
    isRefreshRejected: isPasswordRefreshRejected,
  },
  [LoginMethod.SSO]: {
    refresh: (refreshToken) =>
      refreshOAuthTokens(refreshToken, requireOauthConfig()),
    endServerSession: revokeStoredRefreshToken,
    isRefreshRejected: isOauthRefreshRejected,
  },
};

/**
 * Returns the server calls for the stored session's sign-in method.
 *
 * - Password: `/v1/user/auth/token/refresh` and `/v1/user/auth/signout`.
 * - `loginWithOauth()`: `oauthConfig.tokenUrl` and `oauthConfig.revokeUrl`;
 *   both throw OAUTH_NOT_CONFIGURED when `oauthConfig` is missing.
 */
export async function getSessionProvider(): Promise<SessionProvider> {
  return sessionProviders[await getStoredLoginMethod()];
}
