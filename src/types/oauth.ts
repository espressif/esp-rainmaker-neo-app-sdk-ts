/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Result of an OAuth browser session — the full URL the IdP redirected back
 * to, including query parameters (code, state, error, etc.).
 */
export interface ESPOAuthSessionResult {
  returnUrl: string;
}

/**
 * PKCE code verifier + its derived challenge for the authorization-code flow.
 * The verifier is kept by the client and sent at code exchange; the challenge
 * is sent in the initial authorize request.
 */
export interface ESPPkcePair {
  codeVerifier: string;
  /** Base64url(SHA256(codeVerifier)). */
  codeChallenge: string;
}

/**
 * Browser and PKCE helpers that the app supplies for OAuth sign-in.
 *
 * The SDK does not open a browser itself: the app implements this with its
 * platform's system browser and a secure random source. Logout does not use
 * it, because the SDK revokes the refresh token directly.
 */
export interface ESPOAuthAdapter {
  /**
   * Opens `authorizeUrl` in a browser and resolves with the full URL the
   * browser is sent back to once it matches `redirectUri`. That URL carries
   * `code` and `state` on success, or `error` and `error_description`.
   *
   * @param authorizeUrl - Sign-in page URL with every query parameter set.
   * @param redirectUri - Full redirect URI to wait for (`oauthConfig.redirectUri`).
   * @returns The URL the browser was sent back to, or `null` when the user
   *   closed the browser. The SDK turns `null` into `OAUTH_CANCELLED`.
   * @throws When the browser cannot open; the SDK wraps the error in
   *   `OAUTH_SESSION_FAILED`.
   */
  openAuthSession(
    authorizeUrl: string,
    redirectUri: string
  ): Promise<ESPOAuthSessionResult | null>;

  /**
   * Generates a cryptographically-random PKCE code verifier (43–128 chars of
   * `[A-Za-z0-9-._~]`) and its SHA256 challenge.
   */
  generatePkcePair(): Promise<ESPPkcePair>;

  /**
   * Generates a URL-safe random string (≥ 16 bytes of entropy recommended)
   * used as the OAuth `state` parameter for CSRF protection.
   */
  generateState(): Promise<string>;
}

/** Valid values for the OIDC `prompt` parameter sent to the authorize endpoint. */
export type ESPOAuthPrompt = "login" | "none" | "consent" | "select_account";

/** Options accepted by `ESPRMNeoAuth.loginWithOauth`. */
export interface ESPLoginWithOauthOptions {
  /**
   * OIDC `prompt` sent to the sign-in page. `"login"` makes the page ask for
   * the account even when the browser is still signed in, for example to
   * switch accounts. Without it, a browser that is still signed in can finish
   * sign-in without asking, even after `logout()`, because logout does not
   * sign the browser out.
   */
  prompt?: ESPOAuthPrompt;
}

/**
 * Sign-in endpoints and client details, checked at `loginWithOauth()` and used by
 * {@link ESPRMNeoAuth.loginWithOauth}, `ESPRMNeoUser.extendSession` and
 * `ESPRMNeoUser.logout`.
 */
export interface ESPOAuthConfig {
  /** Sign-in page endpoint (`.../oauth2/authorize`). */
  authorizeUrl: string;
  /** Token endpoint (`.../oauth2/token`), for sign-in and refresh. */
  tokenUrl: string;
  /** Registered OAuth client id. */
  clientId: string;
  /** Redirect URI registered for this client. */
  redirectUri: string;
  /** Space-separated scopes. Must include `openid`, e.g. `"openid email profile"`. */
  scopes: string;
  /** Optional `resource` sent at sign-in and refresh: the API the tokens are for. */
  resource?: string;
  /** Revoke endpoint used by `logout()`, e.g. `.../oauth2/revoke`. */
  revokeUrl: string;
}
