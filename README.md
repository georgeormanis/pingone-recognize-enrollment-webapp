# Recognize Enrollment Webapp

Simple demo webapp that:

1. Accepts an email username.
2. On Sign In, checks whether the user already exists in PingOne.
3. For new users, starts PingOne Verify, retrieves `SELFIE` verified data, encrypts image and enrolls in Keyless.
4. For existing PingOne users, starts Keyless Web SDK camera authentication directly.
5. Attempts Keyless client-state export and stores artifacts in SQLite.

## Run

```bash
cp .env.example .env
npm install
npm start
```

Open `http://localhost:3000`.

## API

- `POST /api/enrollment/start`
- `POST /api/enrollment/reset`
- `GET /api/enrollment/keyless-websdk-config`
- `GET /api/enrollment/:runId/status`
- `GET /api/enrollment/:runId/result`

## Tests

```bash
npm test
```

## Notes

- AES-GCM-SIV is attempted first via optional runtime provider discovery.
- If unavailable, encryption falls back to AES-GCM.
- Client-state export uses `POST /export-client-state` and is attempted after enrollment without requiring `transaction_jwt` or `seed_entropy`.
- Client-state protection header defaults to `AES-GCM-SIV` (override with `KEYLESS_CLIENT_STATE_ALGORITHM` if needed).
- SQLite uses Node's `node:sqlite` built-in module (Node 25+).
- Optional `PINGONE_POPULATION_ID` is supported for PingOne create-user requests.
- Request/error logs are enabled by default (`APP_DEBUG_LOGS=true`).
- The UI includes an `App Console` panel that logs API requests/responses and workflow step transitions (large payloads are trimmed/redacted).
- Selfie retrieval uses verified-data id lookup (`/verifiedData` list, then `/verifiedData/{id}` fetch).
- Start is resume-aware: if a previous `verifiedDataId` still exists in PingOne, Verify is skipped and the flow continues directly with Keyless.
- If that previous PingOne verified data is expired/missing, the app automatically falls back to a fresh Verify transaction.
- `POST /api/enrollment/reset` clears local stored runs/artifacts for a username (Reset/Logout behavior).
- The UI has a single Sign In action:
  - existing PingOne users -> Keyless enrollment check, then:
    - enrolled in Keyless -> Keyless Web SDK camera auth
    - not enrolled in Keyless -> Verify + enrollment flow
  - new users -> Verify + enrollment flow
- If Verify is cancelled for a user that was created during the same run, the app deletes that temporary PingOne user.
- Web SDK configuration is served by `GET /api/enrollment/keyless-websdk-config`.
- `KEYLESS_AUTHENTICATION_SERVICE_URL` must be set to a full URL (for example: `https://authentication-service-sandbox.eks.core-production.keyless.technology`).
- Web SDK defaults follow the Keyless docs CDN and integrity-based loading pattern (`index.js`, `wasm.js`, `pthreads/wasm.js`).
- Keyless enroll request supports `KL-Scenario`, `KL-Key-Id`, and `KL-Key-Algorithm` headers via env config.
