# Changelog

All notable changes to this project will be documented in this file.  
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) and follows the [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) format.

## [1.2.4]

### Added

#### OAuth Authentication

- Added OAuth login support using ESPRMNeoAuth.loginWithOauth() with OpenID Connect and PKCE.
- Added oauthAdapter and oauthConfig to ESPRMNeoBase.init() to configure browser handling and OAuth endpoints.
- Added session management support for OAuth, including token refresh, revocation, and session expiration handlng.

## [1.2.3]

### Added

#### Services

- Exported ESPRMNeoAPIManager so first-party SDK layers can reuse the Bearer / unsigned User API client for routes this base does not wrap.

### Changed

#### Authentication

- Per-node `assumeRole` service credentials (S3/KVS) now use `POST /v1/groups/{groupId}/nodes/{nodeId}/assumed-roles` instead of embedding `services` and `node_id` in the `/v1/assumed-roles` request.
- `assumeRole` now requires `groupId` alongside `nodeId` when `options.services` is set.

### Removed

#### Public API

- Removed the public re-export of SigV4 signing utilities from `utils/export.ts`; use ESPSigV4APIManager for signed API calls.

## [1.2.2]

### Added

#### Node Management

- Added registerShadowlessDataModel() and isShadowlessDataModel() on ESPRMNeoBase so satellite SDKs can declare data models whose nodes have no AWS IoT shadow.
- Skipped MQTT subscription in the ESPRMNeoNode constructor for nodes whose data model is registered as shadowless, avoiding a guaranteed shadow GET 404.

#### Services

- Exported ESPSigV4APIManager so first-party SDK layers can reuse its temporary-credential lifecycle for signing requests to endpoints outside the base SDK.

## [1.2.1]

### Fixed

#### Authentication

- Fixed expired session tokens not being refreshed automatically when calling getAccessToken() or getIdToken().
- Fixed concurrent token refresh requests by sharing a single in-flight refresh operation.
- Fixed refresh token rotation handling by persisting the new refresh_token returned by the refresh API instead of the previously presented token.
- Fixed session invalidation caused by reusing an already-rotated refresh token, which could trigger backend reuse detection and terminate the user's login session.

## [1.2.0]

### Added

#### Local Control

- Added local control support with mDNS-based node discovery.
- Added local control codec and endpoint constants.
- Added configurable session and version endpoints for adapters.
- Added session connection retries.

## [1.1.0]

### Added

#### Provisioning

- Added an API to reset Wi-Fi credentials on provisioned devices.
- Added support for retrying the provisioning flow after authentication failures.

#### Connectivity

- Added MQTT connection status callbacks for application transport listeners, enabling apps to observe transport connectivity changes in real time.

### Changed

#### Node management

- Persist the node's last known connectivity status during construction, allowing newly created node instances to immediately reflect the previous connectivity state until fresh updates are received.

#### Provisioning

- Improved the provisioning online-wait flow by preventing stale membership shadow data from affecting device onboarding.

### Fixed

#### Provisioning

- Fixed stale membership shadow handling during the provisioning online-wait phase to improve provisioning reliability and online state detection.

## [1.0.0]

### Added

Initial release of `@espressif/rainmaker-neo-base-sdk` — the TypeScript SDK for **ESP RainMaker Neo**.

#### Authentication & user management

- Complete account management, including sign-up, sign-in, password management, session restore, profile management, and temporary credentials.
- Support for phone-number preferred username and `assumeRole` with optional S3/KVS scopes.

#### Provisioning

- Support for BLE provisioning with Assisted Claiming.
- Device discovery helpers (`createESPDevice`, `searchESPDevices`) with adapter interfaces for native iOS/Android modules.

#### Node, device & service management

- Manage devices and services with configuration, parameter control, shadow synchronization, and time-series data.
- Node config sync/reload, delete, param get/set, and device/service lookup.

#### Groups & sharing

- Create and manage groups and subgroups, control groups, and share access with other users.
- Group control via MQTT multicast / bulk parameter updates.
- Share groups, list sharing info, and accept/decline incoming sharing requests.

#### Automations

- Create and manage schedules, triggers, and automations for nodes and groups.

#### Real-time connectivity

- Receive live device updates through AWS IoT MQTT.
- Transport and subscription managers with configurable channel order, failover, and capability discovery.

#### Notifications & integrations

- List, register, and unregister integration endpoints.
- App-supplied adapters for MQTT, storage, and provisioning (React Native and other hosts).

#### SDK core

- `ESPRMNeoBase.configure()` as the primary entry point (`init()` retained as an alias).
- Full TypeScript types across auth, nodes, devices, groups, schedules, triggers, automations, and transports.
