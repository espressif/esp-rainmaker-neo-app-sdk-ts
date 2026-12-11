/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */

import { ESPRMNeoStorage } from "../ESPRMNeoStorage/ESPRMNeoStorage";
import { StorageKeys } from "../../utils/constants";

/**
 * How the user signed in. Stored at sign-in; picks the refresh call
 * (`/v1/user/auth/token/refresh` or `oauthConfig.tokenUrl`) and the logout
 * call (sign-out or revoke).
 */
export const LoginMethod = {
  PASSWORD: "password",
  SSO: "sso",
} as const;

/** One of the {@link LoginMethod} values. */
export type LoginMethodValue = (typeof LoginMethod)[keyof typeof LoginMethod];

/**
 * Reads how the stored session signed in. Anything other than SSO, including
 * nothing stored, counts as password.
 */
export async function getStoredLoginMethod(): Promise<LoginMethodValue> {
  const stored = await ESPRMNeoStorage.getItem(StorageKeys.LOGIN_METHOD);
  return stored === LoginMethod.SSO ? LoginMethod.SSO : LoginMethod.PASSWORD;
}
