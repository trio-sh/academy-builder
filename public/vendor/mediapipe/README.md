# MediaPipe Tasks Vision (vendored)

Used for the meeting background blur: it finds the person in the camera picture, in the browser, on the person's own computer. Nothing is sent anywhere.

- `vision_bundle.mjs`, `wasm/vision_wasm_internal.js`, `wasm/vision_wasm_internal.wasm`: `@mediapipe/tasks-vision` 1.4.0 (Apache License 2.0, see `LICENSE` and `NOTICE`), unmodified, from the npm package.
- `selfie_segmenter.tflite`: Google's selfie segmentation model (float16), Apache License 2.0, from https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite
- Served from our own site (not a CDN) so the meeting never depends on, or tells, a third party.
- Not an npm dependency of the app on purpose: the hosting build installs from three lockfiles and a new dependency breaks it.
