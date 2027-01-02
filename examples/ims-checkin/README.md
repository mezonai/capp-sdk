# IMS Face Check-in Example (`ai.mezon.ims-checkin`)

Retained-mode Rust WebAssembly Channel App implementing the **NCC IMS Face-ID Check-in** workflow (`https://ims.nccsoft.vn/` / `https://ims-api.nccsoft.vn/api`) using [`mezon-capp-sdk`](../../sdks/rust/mezon-capp-sdk) and gesture-gated host camera capture (`CapId::Media` method `2`, previewed via `media://<assetToken>`).

## API Flow (Matching `ims.nccsoft.vn`)
1. **Mezon Login:** `POST https://ims-api.nccsoft.vn/api/auth/login-mezon` with `{"web_app_data": "<encodeURIComponent(webAppData)>"}` → stores `accessToken` and `refreshToken` in device-local KV.
2. **Profile:** `GET https://ims-api.nccsoft.vn/api/user/profile` with `Authorization: Bearer <accessToken>`.
3. **Camera Capture:** Gesture-gated `CapClient::media_capture_camera(640, 480, true, true, gesture_token)` returns a mirrored 4:3 cropped JPEG (`dataUrl`) and full frame (`fullDataUrl`) plus an opaque `assetToken` rendered via `<Image src="media://<assetToken>">`.
4. **Verify & Check-in:** `POST https://ims-api.nccsoft.vn/api/face-id/check-in` with `{"img": "<dataUrl>", "fullImg": "<fullDataUrl>"}`.
   - On HTTP `401`, refreshes once via `GET /auth/refresh` (falling back to fresh Mezon login on `400`/`401`) and replays the request.
   - If `facialRecognitionStatus === "PENDING"` and `probability <= 0.6`, opens a confirmation `<Modal>` (`"Confirm is this you?"`) showing the match percentage.
   - **Confirm / Cancel** calls `PUT https://ims-api.nccsoft.vn/api/face-id/confirm-check-in-is-me` with `{"verifiedImageId", "isAccept", "isReject"}`.
5. **Share to Chat:** Gesture-gated `CapClient::chat_post_card` posts the check-in confirmation card to the channel.

## Commands (from repo root)

```bash
capp build examples/ims-checkin
capp doctor examples/ims-checkin
capp verify examples/ims-checkin/dist/ai.mezon.ims-checkin.mza --allow-unsigned
capp emu examples/ims-checkin --port 4310
node --test examples/ims-checkin/test/ims-checkin.test.mjs
```

> **Note:** By default `capp emu` provides an unsigned dev `webAppData` assertion (`emu_sig`), so live `ims-api.nccsoft.vn` will reject `/auth/login-mezon`. Click **Open Camera & Capture** → **Use Sample Selfie** (or **Upload Photo** / live webcam) to exercise camera capture and `media://` preview interactively, and run `node --test examples/ims-checkin/test/ims-checkin.test.mjs` to exercise every IMS API flow end-to-end against a mock IMS backend.
>
> **Testing against live `ims-api.nccsoft.vn`:**
> - Sign fresh assertions server-side with your Mezon app token (never exposed to the browser):
>   ```bash
>   capp emu examples/ims-checkin --port 4310 --app-token "$MEZON_APP_TOKEN" --user-id "$MEZON_USER_ID"
>   ```
> - Or pass a pre-signed `web_app_data` string (via CLI/env or pasted in-memory in **Permissions → Host Session Auth**):
>   ```bash
>   capp emu examples/ims-checkin --port 4310 --web-app-data "$MEZON_WEB_APP_DATA"
>   ```
> - Or seed `ims_access_token` (and optionally `ims_refresh_token`) directly in the **KV Storage** inspector tab and click **Rebuild & Remount**.
> - Note: IMS `verifyMezonHash` enforces a 60-second `auth_date` window, so your host clock must match real UTC time.
