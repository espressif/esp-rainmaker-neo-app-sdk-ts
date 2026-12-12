/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */

import { ESPRMNeoUser } from "../../ESPRMNeoUser";
import { ESPRMNeoStorage } from "../../services/ESPRMNeoStorage/ESPRMNeoStorage";
import { NodeMQTTOrchestrator } from "../../services/NodeMQTTOrchestrator";
import { getSessionProvider } from "../../services/ESPRMNeoHelpers/SessionProvider";
import { Logger } from "../../utils/logger";
import {
  clearNodeConfigCache,
  clearTokens,
  errorDetail,
  failSafe,
} from "../../utils/userUtils";

const logger = new Logger("Logout");

/**
 * Augments the ESPRMNeoUser class with the `logout` method.
 */
declare module "../../ESPRMNeoUser" {
  interface ESPRMNeoUser {
    /**
     * Logs out: ends the session on the server (best effort), disconnects
     * MQTT, and clears tokens, credentials and local state. For a
     * `loginWithOauth()` user this revokes the refresh token but does not sign
     * the browser out; pass `prompt: "login"` at the next sign-in to ask for
     * the account again.
     *
     * @returns A promise that resolves to `true` if local cleanup completed,
     * `false` if an unexpected error occurred.
     */
    logout(): Promise<boolean>;
  }
}

/**
 * Logs out the user:
 * 1. Ends the server session, best effort:
 *    - `loginWithOauth()` users: revokes the refresh token. Skipped when
 *      `oauthConfig` is missing.
 *    - Password users: `POST /v1/user/auth/signout`.
 * 2. Disconnects MQTT and resets the orchestrator session.
 * 3. Clears tokens, AWS credentials and the node config cache.
 * A failing server call never blocks the local cleanup.
 */
ESPRMNeoUser.prototype.logout = async function (): Promise<boolean> {
  logger.debug("logout called");

  try {
    await failSafe("endServerSession", async () => {
      const provider = await getSessionProvider();
      await provider.endServerSession();
    });
    await failSafe("disconnectMQTT", () => this.disconnectMQTT());
    await failSafe("resetMqttSession", () => {
      NodeMQTTOrchestrator.resetSession();
    });
    await failSafe("clearTokens", clearTokens);
    await failSafe("clearAwsCredentials", () =>
      ESPRMNeoStorage.clearTemporaryCredentials()
    );
    await failSafe("clearNodeConfigCache", clearNodeConfigCache);

    logger.debug("logout succeeded");
    return true;
  } catch (error) {
    logger.error("logout failed", { error: errorDetail(error) });
    return false;
  }
};
