/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */

import { toUserTokens } from "../../src/services/ESPRMNeoHelpers/TokenResponse";
import { AuthErrorCodes } from "../../src/utils/constants";

const FULL = {
  access_token: "access",
  id_token: "id",
  refresh_token: "new-refresh",
};

describe("toUserTokens", () => {
  it("maps a sign-in response", () => {
    expect(toUserTokens(FULL)).toEqual({
      accessToken: "access",
      idToken: "id",
      refreshToken: "new-refresh",
    });
  });

  it("sign-in: throws LOGIN_FAILED_MISSING_TOKENS without a refresh token", () => {
    expect(() =>
      toUserTokens({ access_token: "access", id_token: "id" })
    ).toThrow(
      expect.objectContaining({
        code: AuthErrorCodes.LOGIN_FAILED_MISSING_TOKENS,
      })
    );
  });

  it("sign-in: throws LOGIN_FAILED_MISSING_TOKENS for an empty body", () => {
    expect(() => toUserTokens(null)).toThrow(
      expect.objectContaining({
        code: AuthErrorCodes.LOGIN_FAILED_MISSING_TOKENS,
      })
    );
  });

  it("refresh: returns the new refresh token when one comes back", () => {
    expect(toUserTokens(FULL, "sent-refresh").refreshToken).toBe("new-refresh");
  });

  it("refresh: keeps the sent refresh token when none comes back", () => {
    expect(
      toUserTokens({ access_token: "access", id_token: "id" }, "sent-refresh")
        .refreshToken
    ).toBe("sent-refresh");
  });

  it("refresh: throws TOKEN_REFRESH_FAILED_MISSING_TOKENS without an id token", () => {
    expect(() =>
      toUserTokens({ access_token: "access" }, "sent-refresh")
    ).toThrow(
      expect.objectContaining({
        code: AuthErrorCodes.TOKEN_REFRESH_FAILED_MISSING_TOKENS,
      })
    );
  });
});
