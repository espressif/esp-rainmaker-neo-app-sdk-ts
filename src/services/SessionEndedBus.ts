/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */

import { ESPSessionEndedData } from "../types/subscription";
import { Logger } from "../utils/logger";

const logger = new Logger("SessionEndedBus");

type SessionEndedListener = (data: ESPSessionEndedData) => void;

/**
 * Listeners registered with `user.subscribe(ESPRMNeoEventType.sessionEnded, cb)`.
 * Process wide, because the session is shared by every user object.
 */
const listeners = new Set<SessionEndedListener>();

/**
 * Registers a listener for the end of the stored session.
 *
 * @param listener - Invoked with the reason the session ended.
 * @returns An unsubscribe function that removes the listener.
 */
export function subscribeSessionEnded(
  listener: SessionEndedListener
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Calls every registered listener. A listener that throws does not stop the
 * others.
 *
 * @param data - Why the session ended.
 */
export function emitSessionEnded(data: ESPSessionEndedData): void {
  listeners.forEach((listener) => {
    try {
      listener(data);
    } catch (error) {
      logger.error("sessionEnded listener threw", error);
    }
  });
}
