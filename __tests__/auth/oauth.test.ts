/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Unit suite for OAuth sign-in: loginWithOauth, the saved sign-in method
 * across a restart, session refresh, and logout revoke.
 *
 * ★ Runs on the shared SDK test harness. The token and revoke endpoints are
 * plain `fetch` calls, so `global.fetch` is spied per test.
 */

// Unmock ESPRMNeoAuth so prototype methods are tested for real (it is
// class-mocked globally in setup.ts).
jest.unmock("../../src/ESPRMNeoAuth");

import { ESPAuthError, ESPRMNeoAuth } from "../../src/ESPRMNeoAuth";
import { ESPRMNeoUser } from "../../src/ESPRMNeoUser";
import { ESPRMNeoBase } from "../../src/ESPRMNeoBase";
import "../../src/methods/ESPRMNeoAuth/LoginWithOauth";
import "../../src/methods/ESPRMNeoAuth/GetLoggedInUser";
import "../../src/methods/ESPRMNeoUser/Logout";
import "../../src/methods/ESPRMNeoUser/EventSubscription";
import { ESPRMNeoEventType } from "../../src/types/discovery";
import * as tokenExpiry from "../../src/services/ESPRMNeoHelpers/CheckTokenExpiry";
import { AuthErrorCodes, StorageKeys } from "../../src/utils/constants";
import { LoginMethod } from "../../src/services/ESPRMNeoHelpers/LoginMethod";
import { revokeOauthRefreshToken } from "../../src/services/ESPRMNeoHelpers/OAuthHelper";
import type { ESPOAuthAdapter, ESPOAuthConfig } from "../../src/types/oauth";
import { setupSdkTest } from "../../test-utils/sdk-test-harness";

const OAUTH_CONFIG: ESPOAuthConfig = {
  authorizeUrl: "https://id.example.com/oauth2/authorize",
  tokenUrl: "https://id.example.com/oauth2/token",
  revokeUrl: "https://id.example.com/oauth2/revoke",
  clientId: "test-oauth-client",
  redirectUri: "testapp://callback",
  scopes: "openid email",
  resource: "https://api.example.com",
};

const h = setupSdkTest({ config: { oauthConfig: OAUTH_CONFIG } as never });

const TOKENS = {
  accessToken: "sso-access",
  idToken: "sso-id",
  refreshToken: "sso-refresh",
};

const STATE = "state-123";

/** Adapter whose browser returns `returnUrl` (defaults to a good redirect). */
function makeAdapter(
  returnUrl = `testapp://callback?code=auth-code&state=${STATE}`
): jest.Mocked<ESPOAuthAdapter> {
  return {
    generatePkcePair: jest.fn().mockResolvedValue({
      codeVerifier: "verifier",
      codeChallenge: "challenge",
    }),
    generateState: jest.fn().mockResolvedValue(STATE),
    openAuthSession: jest.fn().mockResolvedValue({ returnUrl }),
  };
}

function makeAuth(adapter?: ESPOAuthAdapter, oauthConfig = OAUTH_CONFIG) {
  return new ESPRMNeoAuth({
    oauthAdapter: adapter,
    oauthConfig,
  } as never);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function tokenResponse(refreshToken?: string): Response {
  return jsonResponse({
    access_token: TOKENS.accessToken,
    id_token: TOKENS.idToken,
    ...(refreshToken ? { refresh_token: refreshToken } : {}),
  });
}

let fetchSpy: jest.SpyInstance;

beforeEach(() => {
  fetchSpy = jest.spyOn(global, "fetch");
});

/** Form body of the n-th fetch call. */
function formBody(call = 0): URLSearchParams {
  return new URLSearchParams(fetchSpy.mock.calls[call][1].body as string);
}

// ===========================================================================
// loginWithOauth()
// ===========================================================================
describe("ESPRMNeoAuth.loginWithOauth", () => {
  it("throws OAUTH_NOT_CONFIGURED when the adapter is missing", async () => {
    await expect(makeAuth(undefined).loginWithOauth()).rejects.toMatchObject({
      code: AuthErrorCodes.OAUTH_NOT_CONFIGURED,
    });
  });

  it("opens the sign-in page with PKCE, state, resource and prompt", async () => {
    const adapter = makeAdapter();
    fetchSpy.mockResolvedValue(tokenResponse(TOKENS.refreshToken));

    await makeAuth(adapter).loginWithOauth({ prompt: "login" });

    const [url, redirectUri] = adapter.openAuthSession.mock.calls[0];
    const params = new URL(url).searchParams;
    expect(url.startsWith(OAUTH_CONFIG.authorizeUrl + "?")).toBe(true);
    expect(redirectUri).toBe(OAUTH_CONFIG.redirectUri);
    expect(Object.fromEntries(params)).toEqual({
      response_type: "code",
      client_id: OAUTH_CONFIG.clientId,
      redirect_uri: OAUTH_CONFIG.redirectUri,
      scope: OAUTH_CONFIG.scopes,
      state: STATE,
      code_challenge: "challenge",
      code_challenge_method: "S256",
      resource: OAUTH_CONFIG.resource,
      prompt: "login",
    });
  });

  it("leaves prompt out when not asked for", async () => {
    const adapter = makeAdapter();
    fetchSpy.mockResolvedValue(tokenResponse(TOKENS.refreshToken));

    await makeAuth(adapter).loginWithOauth();

    const url = adapter.openAuthSession.mock.calls[0][0];
    expect(new URL(url).searchParams.has("prompt")).toBe(false);
  });

  it("exchanges the code with the verifier and stores an SSO session", async () => {
    fetchSpy.mockResolvedValue(tokenResponse(TOKENS.refreshToken));

    const user = await makeAuth(makeAdapter()).loginWithOauth();

    expect(user).toBeInstanceOf(ESPRMNeoUser);
    expect(fetchSpy).toHaveBeenCalledWith(
      OAUTH_CONFIG.tokenUrl,
      expect.objectContaining({ method: "POST" })
    );
    expect(Object.fromEntries(formBody())).toEqual({
      grant_type: "authorization_code",
      client_id: OAUTH_CONFIG.clientId,
      redirect_uri: OAUTH_CONFIG.redirectUri,
      code: "auth-code",
      code_verifier: "verifier",
    });
    expect(h.storage.setItem).toHaveBeenCalledWith(
      StorageKeys.REFRESHTOKEN,
      TOKENS.refreshToken
    );
    expect(h.storage.setItem).toHaveBeenCalledWith(
      StorageKeys.LOGIN_METHOD,
      LoginMethod.SSO
    );
  });

  it.each([
    [
      "state does not match",
      "testapp://callback?code=auth-code&state=other",
      AuthErrorCodes.OAUTH_STATE_MISMATCH,
    ],
    [
      "the sign-in page returns an error",
      `testapp://callback?error=access_denied&state=${STATE}`,
      AuthErrorCodes.OAUTH_IDP_ERROR,
    ],
    [
      "the redirect has no code",
      `testapp://callback?state=${STATE}`,
      AuthErrorCodes.OAUTH_NO_CODE,
    ],
  ])(
    "throws when %s, without calling the token endpoint",
    async (_c, url, code) => {
      await expect(
        makeAuth(makeAdapter(url)).loginWithOauth()
      ).rejects.toMatchObject({ code });
      expect(fetchSpy).not.toHaveBeenCalled();
    }
  );

  it("throws OAUTH_TOKEN_EXCHANGE_FAILED when the token endpoint refuses", async () => {
    fetchSpy.mockResolvedValue(jsonResponse({ error: "invalid_grant" }, 400));

    await expect(
      makeAuth(makeAdapter()).loginWithOauth()
    ).rejects.toMatchObject({
      code: AuthErrorCodes.OAUTH_TOKEN_EXCHANGE_FAILED,
    });
    expect(h.storage.setItem).not.toHaveBeenCalledWith(
      StorageKeys.LOGIN_METHOD,
      expect.anything()
    );
  });

  it("throws OAUTH_CANCELLED when the adapter returns null", async () => {
    const adapter = makeAdapter();
    adapter.openAuthSession.mockResolvedValue(null);

    const error = await makeAuth(adapter)
      .loginWithOauth()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ESPAuthError);
    expect(error).toMatchObject({ code: AuthErrorCodes.OAUTH_CANCELLED });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("wraps an adapter failure in OAUTH_SESSION_FAILED", async () => {
    const adapter = makeAdapter();
    const cause = new Error("no browser");
    adapter.openAuthSession.mockRejectedValue(cause);

    const error = await makeAuth(adapter)
      .loginWithOauth()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ESPAuthError);
    expect(error).toMatchObject({
      code: AuthErrorCodes.OAUTH_SESSION_FAILED,
      originalError: cause,
    });
    expect((error as Error).message).toContain("no browser");
  });

  it.each([
    ["scopes has no openid", { scopes: "email profile" }],
    ["revokeUrl is not a URL", { revokeUrl: "revoke" }],
    ["clientId is blank", { clientId: " " }],
  ])(
    "throws OAUTH_CONFIG_INVALID when %s, before opening the page",
    async (_c, change) => {
      const adapter = makeAdapter();

      await expect(
        makeAuth(adapter, { ...OAUTH_CONFIG, ...change }).loginWithOauth()
      ).rejects.toMatchObject({ code: AuthErrorCodes.OAUTH_CONFIG_INVALID });
      expect(adapter.openAuthSession).not.toHaveBeenCalled();
    }
  );
});

// ===========================================================================
// getLoggedInUser() after a restart
// ===========================================================================
describe("ESPRMNeoAuth.getLoggedInUser keeps the sign-in method", () => {
  it("keeps an SSO session as SSO", async () => {
    new ESPRMNeoUser(TOKENS, LoginMethod.SSO);
    h.storage.setItem.mockClear();

    const user = await makeAuth().getLoggedInUser();

    expect(user).toBeInstanceOf(ESPRMNeoUser);
    expect(h.storage.setItem).toHaveBeenCalledWith(
      StorageKeys.LOGIN_METHOD,
      LoginMethod.SSO
    );
    expect(await h.storage.getItem(StorageKeys.LOGIN_METHOD)).toBe(
      LoginMethod.SSO
    );
  });

  it("refreshes an expired SSO session at the token endpoint", async () => {
    new ESPRMNeoUser(TOKENS, LoginMethod.SSO);
    jest
      .spyOn(tokenExpiry, "isTokenExpired")
      .mockReturnValueOnce(true)
      .mockReturnValue(false);
    fetchSpy.mockResolvedValue(tokenResponse("rotated-refresh"));

    await makeAuth().getLoggedInUser();

    expect(fetchSpy).toHaveBeenCalledWith(
      OAUTH_CONFIG.tokenUrl,
      expect.anything()
    );
    expect(h.userApi.postUserApi).not.toHaveBeenCalled();
    expect(await h.storage.getItem(StorageKeys.LOGIN_METHOD)).toBe(
      LoginMethod.SSO
    );
  });

  it("treats a session with no saved method as password", async () => {
    new ESPRMNeoUser(TOKENS);
    await h.storage.removeItem(StorageKeys.LOGIN_METHOD);

    await makeAuth().getLoggedInUser();

    expect(await h.storage.getItem(StorageKeys.LOGIN_METHOD)).toBe(
      LoginMethod.PASSWORD
    );
  });
});

// ===========================================================================
// ESPRMNeoUser.extendSession()
// ===========================================================================
describe("ESPRMNeoUser.extendSession", () => {
  let getConfigSpy: jest.SpyInstance | undefined;

  afterEach(() => {
    getConfigSpy?.mockRestore();
    getConfigSpy = undefined;
  });

  it("SSO: refreshes at tokenUrl and stores the rotated refresh token", async () => {
    new ESPRMNeoUser(TOKENS, LoginMethod.SSO);
    fetchSpy.mockResolvedValue(tokenResponse("rotated-refresh"));

    await ESPRMNeoUser.extendSession(TOKENS.refreshToken);

    expect(Object.fromEntries(formBody())).toEqual({
      grant_type: "refresh_token",
      client_id: OAUTH_CONFIG.clientId,
      refresh_token: TOKENS.refreshToken,
      resource: OAUTH_CONFIG.resource,
    });
    expect(await h.storage.getItem(StorageKeys.REFRESHTOKEN)).toBe(
      "rotated-refresh"
    );
  });

  it("SSO: keeps the old refresh token when none comes back", async () => {
    new ESPRMNeoUser(TOKENS, LoginMethod.SSO);
    fetchSpy.mockResolvedValue(tokenResponse());

    await ESPRMNeoUser.extendSession(TOKENS.refreshToken);

    expect(await h.storage.getItem(StorageKeys.REFRESHTOKEN)).toBe(
      TOKENS.refreshToken
    );
  });

  it("SSO: a refused refresh token clears the session and fires sessionEnded", async () => {
    const user = new ESPRMNeoUser(TOKENS, LoginMethod.SSO);
    const onSessionEnded = jest.fn();
    user.subscribe(ESPRMNeoEventType.sessionEnded, onSessionEnded);
    fetchSpy.mockResolvedValue(jsonResponse({ error: "invalid_grant" }, 400));

    const refresh = ESPRMNeoUser.extendSession(TOKENS.refreshToken);

    await expect(refresh).rejects.toBeInstanceOf(ESPAuthError);
    await expect(refresh).rejects.toMatchObject({
      code: AuthErrorCodes.OAUTH_REFRESH_FAILED,
    });
    expect(await h.storage.getItem(StorageKeys.REFRESHTOKEN)).toBeNull();
    expect(await h.storage.getItem(StorageKeys.ACCESSTOKEN)).toBeNull();
    expect(onSessionEnded).toHaveBeenCalledWith({ reason: "refreshRejected" });
    user.unsubscribe(ESPRMNeoEventType.sessionEnded);
  });

  it("SSO: a refusal after a new sign-in keeps the new session", async () => {
    const user = new ESPRMNeoUser(TOKENS, LoginMethod.SSO);
    const onSessionEnded = jest.fn();
    user.subscribe(ESPRMNeoEventType.sessionEnded, onSessionEnded);
    fetchSpy.mockImplementation(async () => {
      await h.storage.setItem(StorageKeys.REFRESHTOKEN, "next-session-refresh");
      return jsonResponse({ error: "invalid_grant" }, 400);
    });

    await expect(
      ESPRMNeoUser.extendSession(TOKENS.refreshToken)
    ).rejects.toMatchObject({ code: AuthErrorCodes.OAUTH_REFRESH_FAILED });
    expect(await h.storage.getItem(StorageKeys.REFRESHTOKEN)).toBe(
      "next-session-refresh"
    );
    expect(onSessionEnded).not.toHaveBeenCalled();
    user.unsubscribe(ESPRMNeoEventType.sessionEnded);
  });

  it("SSO: another token endpoint error keeps the session", async () => {
    const user = new ESPRMNeoUser(TOKENS, LoginMethod.SSO);
    const onSessionEnded = jest.fn();
    user.subscribe(ESPRMNeoEventType.sessionEnded, onSessionEnded);
    fetchSpy.mockResolvedValue(jsonResponse({ error: "invalid_request" }, 400));

    await expect(
      ESPRMNeoUser.extendSession(TOKENS.refreshToken)
    ).rejects.toMatchObject({ code: AuthErrorCodes.OAUTH_REFRESH_FAILED });
    expect(await h.storage.getItem(StorageKeys.REFRESHTOKEN)).toBe(
      TOKENS.refreshToken
    );
    expect(onSessionEnded).not.toHaveBeenCalled();
    user.unsubscribe(ESPRMNeoEventType.sessionEnded);
  });

  it("SSO: a network failure keeps the session", async () => {
    const user = new ESPRMNeoUser(TOKENS, LoginMethod.SSO);
    const onSessionEnded = jest.fn();
    user.subscribe(ESPRMNeoEventType.sessionEnded, onSessionEnded);
    fetchSpy.mockRejectedValue(new TypeError("Network request failed"));

    await expect(
      ESPRMNeoUser.extendSession(TOKENS.refreshToken)
    ).rejects.toMatchObject({ code: AuthErrorCodes.OAUTH_REFRESH_FAILED });
    expect(await h.storage.getItem(StorageKeys.REFRESHTOKEN)).toBe(
      TOKENS.refreshToken
    );
    expect(onSessionEnded).not.toHaveBeenCalled();
    user.unsubscribe(ESPRMNeoEventType.sessionEnded);
  });

  it("password: a 401 refresh clears the session and fires sessionEnded", async () => {
    const user = new ESPRMNeoUser(TOKENS, LoginMethod.PASSWORD);
    const onSessionEnded = jest.fn();
    user.subscribe(ESPRMNeoEventType.sessionEnded, onSessionEnded);
    h.userApi.postUserApi.mockRejectedValue(
      Object.assign(new Error("Unauthorized"), { status: 401 })
    );

    await expect(
      ESPRMNeoUser.extendSession(TOKENS.refreshToken)
    ).rejects.toMatchObject({ status: 401 });
    expect(await h.storage.getItem(StorageKeys.REFRESHTOKEN)).toBeNull();
    expect(onSessionEnded).toHaveBeenCalledWith({ reason: "refreshRejected" });
    user.unsubscribe(ESPRMNeoEventType.sessionEnded);
  });

  it("password: a 500 refresh keeps the session", async () => {
    new ESPRMNeoUser(TOKENS, LoginMethod.PASSWORD);
    h.userApi.postUserApi.mockRejectedValue(
      Object.assign(new Error("Server error"), { status: 500 })
    );

    await expect(
      ESPRMNeoUser.extendSession(TOKENS.refreshToken)
    ).rejects.toMatchObject({ status: 500 });
    expect(await h.storage.getItem(StorageKeys.REFRESHTOKEN)).toBe(
      TOKENS.refreshToken
    );
  });

  it("SSO: two calls at once send the refresh token once", async () => {
    new ESPRMNeoUser(TOKENS, LoginMethod.SSO);
    fetchSpy.mockResolvedValue(tokenResponse("rotated-refresh"));

    await Promise.all([
      ESPRMNeoUser.extendSession(TOKENS.refreshToken),
      ESPRMNeoUser.extendSession(TOKENS.refreshToken),
    ]);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await h.storage.getItem(StorageKeys.REFRESHTOKEN)).toBe(
      "rotated-refresh"
    );
  });

  it("SSO: a call with the already replaced refresh token sends nothing", async () => {
    new ESPRMNeoUser(TOKENS, LoginMethod.SSO);
    fetchSpy.mockResolvedValue(tokenResponse("rotated-refresh"));

    await ESPRMNeoUser.extendSession(TOKENS.refreshToken);
    await ESPRMNeoUser.extendSession(TOKENS.refreshToken);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await h.storage.getItem(StorageKeys.REFRESHTOKEN)).toBe(
      "rotated-refresh"
    );
  });

  it("password: refreshes again with the same refresh token", async () => {
    new ESPRMNeoUser(TOKENS, LoginMethod.PASSWORD);
    h.userApi.postUserApi.mockResolvedValue({
      access_token: "pw-access",
      id_token: "pw-id",
      refresh_token: TOKENS.refreshToken,
    });

    await ESPRMNeoUser.extendSession(TOKENS.refreshToken);
    await ESPRMNeoUser.extendSession(TOKENS.refreshToken);

    expect(h.userApi.postUserApi).toHaveBeenCalledTimes(2);
  });

  it("SSO: throws OAUTH_NOT_CONFIGURED when oauthConfig is missing", async () => {
    new ESPRMNeoUser(TOKENS, LoginMethod.SSO);
    getConfigSpy = jest
      .spyOn(ESPRMNeoBase, "getConfig")
      .mockReturnValue({} as never);

    await expect(
      ESPRMNeoUser.extendSession(TOKENS.refreshToken)
    ).rejects.toMatchObject({ code: AuthErrorCodes.OAUTH_NOT_CONFIGURED });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("password: uses the backend refresh call, not tokenUrl", async () => {
    new ESPRMNeoUser(TOKENS, LoginMethod.PASSWORD);
    h.userApi.postUserApi.mockResolvedValue({
      access_token: "pw-access",
      id_token: "pw-id",
      refresh_token: "pw-refresh",
    });

    await ESPRMNeoUser.extendSession(TOKENS.refreshToken);

    expect(h.userApi.postUserApi).toHaveBeenCalledWith(
      expect.stringContaining("token/refresh"),
      expect.objectContaining({ refresh_token: TOKENS.refreshToken })
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// logout()
// ===========================================================================
describe("ESPRMNeoUser.logout for an SSO session", () => {
  it("revokes the refresh token, skips signout and clears the method", async () => {
    fetchSpy.mockResolvedValue(new Response(null, { status: 200 }));
    const user = new ESPRMNeoUser(TOKENS, LoginMethod.SSO);

    expect(await user.logout()).toBe(true);

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://id.example.com/oauth2/revoke",
      expect.objectContaining({ method: "POST" })
    );
    expect(Object.fromEntries(formBody())).toEqual({
      token: TOKENS.refreshToken,
      client_id: OAUTH_CONFIG.clientId,
    });
    expect(h.userApi.postUserApiWithBearer).not.toHaveBeenCalled();
    expect(h.storage.removeItem).toHaveBeenCalledWith(StorageKeys.LOGIN_METHOD);
  });

  it("still clears local state when the revoke call fails", async () => {
    fetchSpy.mockRejectedValue(new Error("offline"));
    const user = new ESPRMNeoUser(TOKENS, LoginMethod.SSO);

    expect(await user.logout()).toBe(true);
    expect(h.storage.removeItem).toHaveBeenCalledWith(StorageKeys.REFRESHTOKEN);
  });

  it("skips the revoke and still clears local state when oauthConfig is missing", async () => {
    const user = new ESPRMNeoUser(TOKENS, LoginMethod.SSO);
    const getConfigSpy = jest
      .spyOn(ESPRMNeoBase, "getConfig")
      .mockReturnValue({} as never);

    try {
      expect(await user.logout()).toBe(true);
    } finally {
      getConfigSpy.mockRestore();
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.userApi.postUserApiWithBearer).not.toHaveBeenCalled();
    expect(h.storage.removeItem).toHaveBeenCalledWith(StorageKeys.REFRESHTOKEN);
  });
});

// ===========================================================================
// revokeOauthRefreshToken()
// ===========================================================================
describe("revokeOauthRefreshToken", () => {
  it("posts to revokeUrl", async () => {
    fetchSpy.mockResolvedValue(new Response(null, { status: 200 }));

    await revokeOauthRefreshToken("rt", {
      ...OAUTH_CONFIG,
      revokeUrl: "https://id.example.com/custom/revoke",
    });

    expect(fetchSpy.mock.calls[0][0]).toBe(
      "https://id.example.com/custom/revoke"
    );
  });

  it("retries on 503 and stops after a success", async () => {
    jest.useFakeTimers();
    try {
      fetchSpy
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(new Response(null, { status: 200 }));

      const done = revokeOauthRefreshToken("rt", OAUTH_CONFIG);
      await jest.runAllTimersAsync();
      await done;

      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not throw on other failed responses", async () => {
    fetchSpy.mockResolvedValue(new Response(null, { status: 400 }));

    await expect(
      revokeOauthRefreshToken("rt", OAUTH_CONFIG)
    ).resolves.toBeUndefined();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
