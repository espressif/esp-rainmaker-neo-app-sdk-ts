/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */

import { ESPAuthError } from "../../utils/error/ESPAuthError";
import { authErrorMessages } from "../../utils/error/errorMessages";
import { AuthErrorCodes } from "../../utils/constants";
import { Logger } from "../../utils/logger";
import type { ESPOAuthConfig } from "../../types/oauth";
import type { UserTokensData } from "../../types/input";
import { toUserTokens } from "./TokenResponse";

const logger = new Logger("OAuthHelper");

/** Token endpoint response: tokens on success, `error` fields on failure. */
export interface OAuthTokenResponse {
  access_token?: string;
  id_token?: string;
  refresh_token?: string;
  error?: string;
  error_description?: string;
}

/** The two token calls, each with its own error code. */
type TokenErrorCode =
  | typeof AuthErrorCodes.OAUTH_TOKEN_EXCHANGE_FAILED
  | typeof AuthErrorCodes.OAUTH_REFRESH_FAILED;

/**
 * POSTs a form to the token endpoint and returns the parsed response.
 *
 * @param tokenUrl - `oauthConfig.tokenUrl`.
 * @param body - Form fields, including `grant_type`.
 * @param errorCode - Code to throw with when the call fails.
 * @returns The token endpoint's JSON response.
 * @throws {ESPAuthError} `errorCode` when the request cannot be sent, the
 *   reply is not JSON, or the server refuses it.
 */
export async function postOAuthTokenRequest(
  tokenUrl: string,
  body: URLSearchParams,
  errorCode: TokenErrorCode
): Promise<OAuthTokenResponse> {
  const baseMessage = authErrorMessages[errorCode];

  let response: Response;
  let payload: OAuthTokenResponse;
  try {
    response = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    payload = await response.json();
  } catch (error) {
    throw new ESPAuthError(errorCode, baseMessage, error);
  }

  if (!response.ok) {
    const desc = payload.error_description ?? payload.error;
    throw new ESPAuthError(
      errorCode,
      desc ? `${baseMessage}: ${desc}` : baseMessage,
      payload
    );
  }
  return payload;
}

/**
 * Refreshes a session that began with `loginWithOauth()`, at
 * `oauthConfig.tokenUrl` with `grant_type=refresh_token`.
 *
 * `/v1/user/auth/token/refresh` only accepts tokens of the backend's own
 * password client, so these sessions refresh here instead. The server returns
 * a new refresh token and the old one stops working; if a server returns
 * none, the given token is kept.
 *
 * @param refreshToken - Refresh token of the current session.
 * @param oauthConfig - The SDK's OAuth config.
 * @returns New access, id and refresh tokens.
 * @throws {ESPAuthError} OAUTH_REFRESH_FAILED when the call fails or is
 *   refused; TOKEN_REFRESH_FAILED_MISSING_TOKENS when tokens are missing.
 */
export async function refreshOAuthTokens(
  refreshToken: string,
  oauthConfig: ESPOAuthConfig
): Promise<UserTokensData> {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: oauthConfig.clientId,
    refresh_token: refreshToken,
  });
  if (oauthConfig.resource) {
    body.set("resource", oauthConfig.resource);
  }

  const payload = await postOAuthTokenRequest(
    oauthConfig.tokenUrl,
    body,
    AuthErrorCodes.OAUTH_REFRESH_FAILED
  );
  return toUserTokens(payload, refreshToken);
}

/** Max attempts for the revoke call when the server returns HTTP 503. */
const REVOKE_MAX_ATTEMPTS = 3;
/** Wait between revoke attempts (ms), multiplied by the attempt number. */
const REVOKE_RETRY_BACKOFF_MS = 400;

/**
 * Revokes a refresh token at `oauthConfig.revokeUrl`. Retries on HTTP 503.
 *
 * @param refreshToken - The refresh token to revoke.
 * @param oauthConfig - The SDK's OAuth config.
 * @returns Resolves on success. Other failed responses are logged and ignored.
 * @throws The network error when the request cannot be sent.
 */
export async function revokeOauthRefreshToken(
  refreshToken: string,
  oauthConfig: ESPOAuthConfig
): Promise<void> {
  const body = new URLSearchParams({
    token: refreshToken,
    client_id: oauthConfig.clientId,
  }).toString();

  for (let attempt = 1; attempt <= REVOKE_MAX_ATTEMPTS; attempt++) {
    const response = await fetch(oauthConfig.revokeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });

    // RFC 7009: 200 on success, also for a token the server does not know.
    if (response.ok) {
      logger.debug("revoke → ok", { attempt });
      return;
    }

    if (response.status === 503 && attempt < REVOKE_MAX_ATTEMPTS) {
      const wait = REVOKE_RETRY_BACKOFF_MS * attempt;
      logger.debug("revoke → 503, retrying", { attempt, wait });
      await new Promise((resolve) => setTimeout(resolve, wait));
      continue;
    }

    logger.warn("revoke → failed", { status: response.status, attempt });
    return;
  }
}

/** True when `value` parses as an http or https URL. */
function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Checks that `oauthConfig` has every field sign-in needs: http(s) endpoint
 * URLs, a client id, a redirect URI, and an `openid` scope.
 *
 * @param oauthConfig - The SDK's OAuth config.
 * @throws {ESPAuthError} OAUTH_CONFIG_INVALID naming the first bad field.
 */
export function validateOAuthConfig(oauthConfig: ESPOAuthConfig): void {
  const problem = (() => {
    for (const key of ["authorizeUrl", "tokenUrl", "revokeUrl"] as const) {
      if (!isHttpUrl(oauthConfig[key] ?? ""))
        return `${key} must be an http(s) URL`;
    }
    if (!oauthConfig.clientId?.trim()) return "clientId is required";
    if (!oauthConfig.redirectUri?.trim()) return "redirectUri is required";
    if (!(oauthConfig.scopes ?? "").split(/\s+/).includes("openid")) {
      return 'scopes must include "openid"';
    }
    return undefined;
  })();

  if (problem) {
    throw new ESPAuthError(
      AuthErrorCodes.OAUTH_CONFIG_INVALID,
      `${authErrorMessages.OAUTH_CONFIG_INVALID}: ${problem}`
    );
  }
}
