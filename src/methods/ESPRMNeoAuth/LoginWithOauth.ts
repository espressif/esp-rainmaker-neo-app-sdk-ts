/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */

import { ESPAuthError, ESPRMNeoAuth } from "../../ESPRMNeoAuth";
import { ESPRMNeoUser } from "../../ESPRMNeoUser";
import { UserTokensData } from "../../types/input";
import {
  ESPLoginWithOauthOptions,
  ESPOAuthAdapter,
  ESPOAuthConfig,
  ESPOAuthPrompt,
} from "../../types/oauth";
import { Logger } from "../../utils/logger";
import { AuthErrorCodes } from "../../utils/constants";
import { LoginMethod } from "../../services/ESPRMNeoHelpers/LoginMethod";
import {
  postOAuthTokenRequest,
  validateOAuthConfig,
} from "../../services/ESPRMNeoHelpers/OAuthHelper";
import { toUserTokens } from "../../services/ESPRMNeoHelpers/TokenResponse";
import { authErrorMessages } from "../../utils/error/errorMessages";

const logger = new Logger("LoginWithOauth");

/**
 * Augments the ESPRMNeoAuth class with the `loginWithOauth` method.
 */
declare module "../../ESPRMNeoAuth" {
  interface ESPRMNeoAuth {
    /**
     * Signs the user in on the sign-in page (OpenID Connect, authorization
     * code with PKCE) and returns the signed-in user.
     *
     * Opens the page through `oauthAdapter`, then exchanges the returned code
     * at `oauthConfig.tokenUrl`. Needs `oauthAdapter` and `oauthConfig` in the
     * SDK config.
     *
     * @param options - Optional; `prompt: "login"` makes the page ask for the
     *   account again.
     * @returns The signed-in user.
     * @throws {ESPAuthError} OAUTH_NOT_CONFIGURED when the adapter or config is
     *   missing; OAUTH_CONFIG_INVALID when `oauthConfig` is incomplete;
     *   OAUTH_CANCELLED when the user closes the page;
     *   OAUTH_SESSION_FAILED when the page cannot open; OAUTH_IDP_ERROR,
     *   OAUTH_STATE_MISMATCH or OAUTH_NO_CODE when the redirect is wrong;
     *   OAUTH_TOKEN_EXCHANGE_FAILED when the token call fails;
     *   LOGIN_FAILED_MISSING_TOKENS when tokens are missing.
     */
    loginWithOauth(options?: ESPLoginWithOauthOptions): Promise<ESPRMNeoUser>;
  }
}

ESPRMNeoAuth.prototype.loginWithOauth = async function (
  options?: ESPLoginWithOauthOptions
): Promise<ESPRMNeoUser> {
  const cfg = this.getConfig();
  const adapter = cfg.oauthAdapter;
  const oauthConfig = cfg.oauthConfig;
  if (!adapter || !oauthConfig) {
    throw new ESPAuthError(
      AuthErrorCodes.OAUTH_NOT_CONFIGURED,
      authErrorMessages.OAUTH_NOT_CONFIGURED
    );
  }
  validateOAuthConfig(oauthConfig);

  const { codeVerifier, codeChallenge } = await adapter.generatePkcePair();
  const state = await adapter.generateState();

  const authorizeUrl = buildAuthorizeUrl(
    oauthConfig,
    state,
    codeChallenge,
    options?.prompt
  );
  logger.debug("loginWithOauth → opening authorize session", {
    prompt: options?.prompt,
  });
  const returnUrl = await openSignInPage(
    adapter,
    authorizeUrl,
    oauthConfig.redirectUri
  );

  const code = extractCodeFromReturn(returnUrl, state);
  logger.debug("loginWithOauth → exchanging code for tokens");
  const tokens = await exchangeCodeForTokens(oauthConfig, code, codeVerifier);

  return new ESPRMNeoUser(tokens, LoginMethod.SSO);
};

/**
 * Opens the sign-in page through the adapter and returns the redirect URL.
 *
 * @throws {ESPAuthError} OAUTH_CANCELLED when the adapter returns `null`
 *   (the user closed the page); OAUTH_SESSION_FAILED when the adapter throws.
 */
async function openSignInPage(
  adapter: ESPOAuthAdapter,
  authorizeUrl: string,
  redirectUri: string
): Promise<string> {
  let result: Awaited<ReturnType<ESPOAuthAdapter["openAuthSession"]>>;
  try {
    result = await adapter.openAuthSession(authorizeUrl, redirectUri);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ESPAuthError(
      AuthErrorCodes.OAUTH_SESSION_FAILED,
      `${authErrorMessages.OAUTH_SESSION_FAILED}: ${detail}`,
      error
    );
  }
  if (!result) {
    throw new ESPAuthError(
      AuthErrorCodes.OAUTH_CANCELLED,
      authErrorMessages.OAUTH_CANCELLED
    );
  }
  return result.returnUrl;
}

/** Sign-in page URL with PKCE, state, and the optional resource and prompt. */
function buildAuthorizeUrl(
  oauthConfig: ESPOAuthConfig,
  state: string,
  codeChallenge: string,
  prompt?: ESPOAuthPrompt
): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: oauthConfig.clientId,
    redirect_uri: oauthConfig.redirectUri,
    scope: oauthConfig.scopes,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });
  if (oauthConfig.resource) {
    params.set("resource", oauthConfig.resource);
  }
  if (prompt) {
    params.set("prompt", prompt);
  }
  const sep = oauthConfig.authorizeUrl.includes("?") ? "&" : "?";
  return `${oauthConfig.authorizeUrl}${sep}${params.toString()}`;
}

/**
 * Parses the browser return URL, verifies `state` matches, and returns `code`.
 */
function extractCodeFromReturn(
  returnUrl: string,
  expectedState: string
): string {
  let parsed: URL;
  try {
    parsed = new URL(returnUrl);
  } catch {
    throw new ESPAuthError(
      AuthErrorCodes.OAUTH_NO_CODE,
      authErrorMessages.OAUTH_NO_CODE
    );
  }
  const returnedState = parsed.searchParams.get("state");
  if (returnedState !== expectedState) {
    throw new ESPAuthError(
      AuthErrorCodes.OAUTH_STATE_MISMATCH,
      authErrorMessages.OAUTH_STATE_MISMATCH
    );
  }
  const err = parsed.searchParams.get("error");
  if (err) {
    const detail = parsed.searchParams.get("error_description") ?? err;
    throw new ESPAuthError(
      AuthErrorCodes.OAUTH_IDP_ERROR,
      `${authErrorMessages.OAUTH_IDP_ERROR}: ${detail}`
    );
  }
  const code = parsed.searchParams.get("code");
  if (!code) {
    throw new ESPAuthError(
      AuthErrorCodes.OAUTH_NO_CODE,
      authErrorMessages.OAUTH_NO_CODE
    );
  }
  return code;
}

/**
 * Exchanges the authorization code at the token endpoint with PKCE verifier.
 */
async function exchangeCodeForTokens(
  oauthConfig: ESPOAuthConfig,
  code: string,
  codeVerifier: string
): Promise<UserTokensData> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: oauthConfig.clientId,
    redirect_uri: oauthConfig.redirectUri,
    code,
    code_verifier: codeVerifier,
  });

  const payload = await postOAuthTokenRequest(
    oauthConfig.tokenUrl,
    body,
    AuthErrorCodes.OAUTH_TOKEN_EXCHANGE_FAILED
  );

  return toUserTokens(payload);
}
