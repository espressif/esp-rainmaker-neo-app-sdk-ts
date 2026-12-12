/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */

import { ESPAuthError } from "../../utils/error/ESPAuthError";
import { authErrorMessages } from "../../utils/error/errorMessages";
import { AuthErrorCodes } from "../../utils/constants";
import { Logger } from "../../utils/logger";
import type { UserTokensData } from "../../types/input";

const logger = new Logger("TokenResponse");

/** Token fields of a sign-in or refresh response. */
export interface TokenResponseFields {
  access_token?: string;
  id_token?: string;
  refresh_token?: string;
}

/**
 * Maps a sign-in or refresh response to {@link UserTokensData}.
 *
 * For a refresh response, pass the refresh token that was sent: it is kept
 * when the response has none. For a sign-in response, leave it out: the
 * response must then carry a refresh token.
 *
 * @param payload - The response body.
 * @param sentRefreshToken - The refresh token sent with a refresh request.
 * @returns Access, id and refresh tokens.
 * @throws {ESPAuthError} LOGIN_FAILED_MISSING_TOKENS for a sign-in response,
 *   or TOKEN_REFRESH_FAILED_MISSING_TOKENS for a refresh response, when a
 *   required token is missing.
 */
export function toUserTokens(
  payload: TokenResponseFields | null,
  sentRefreshToken?: string
): UserTokensData {
  const refreshToken = payload?.refresh_token || sentRefreshToken;

  if (!payload?.access_token || !payload?.id_token || !refreshToken) {
    const code =
      sentRefreshToken !== undefined
        ? AuthErrorCodes.TOKEN_REFRESH_FAILED_MISSING_TOKENS
        : AuthErrorCodes.LOGIN_FAILED_MISSING_TOKENS;
    logger.debug("Missing required tokens in response", { code });
    throw new ESPAuthError(code, authErrorMessages[code], payload);
  }

  if (!payload.refresh_token) {
    logger.debug("Response has no refresh_token; keeping the one sent");
  }

  return {
    accessToken: payload.access_token,
    idToken: payload.id_token,
    refreshToken,
  };
}
