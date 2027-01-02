# Offline_maker Phase 6 — device benchmark gate
2027-01-02. Started research and benchmark preparation only. A device runtime is **not yet integrated**; Phase 6 requires actual owner phone results and Phase 1–5 release gates.

## Verified candidates
- [Google AI Edge Gallery](https://github.com/google-ai-edge/gallery) and [LiteRT-LM official documentation](https://developers.google.com/edge/litert-lm/overview): native on-device execution, useful as an external benchmark. Use the exact LiteRT format from the Gallery catalog, not GGUF.
- [LiteRT Gemma 3 1B IT](https://huggingface.co/litert-community/Gemma3-1B-IT): model card identifies LiteRT-LM compatibility and Gemma license acceptance. Exact model filename, bytes, SHA-256, download availability and runtime version must be pinned before integration.
- [GGUF Gemma 3 1B IT](https://huggingface.co/ggml-org/gemma-3-1b-it-GGUF): Q4_K_M file ~806 MB, not RAM usage. [llama.cpp Android guide](https://github.com/ggml-org/llama.cpp/blob/master/docs/android.md) describes loading a GGUF from app-private storage with the Android binding. Do not use LiteRT to load GGUF.
- [Gemma Terms](https://ai.google.dev/gemma/terms): review and accept applicable license before obtaining assets. Model redistribution constraints apply separately from runtime code; do not bundle weights in APK, store them in Supabase or proxy through Render.

## Owner benchmark (no personal data)
1. Record exact phone model, SoC, RAM (physical, not virtual RAM), Android version, available storage, battery level and thermal starting state.
2. Install the official [Gallery app on Google Play](https://play.google.com/store/apps/details?id=com.google.ai.edge.gallery), then download Gemma 3 1B IT if offered. Record exact model identifier, quantization, runtime/backend (CPU/GPU), file bytes, app version. No MyPro data is needed.
3. Enable airplane mode after download. Run one cold and three warm trials of each prompt with 1–2K context and 128–256 maximum output tokens when exposed:
   - Reader explanation: "A habit is a repeated behavior triggered by a cue. After a reward, the likelihood of repeating the behavior increases. Explain the passage in plain English, without adding unsupported claims."
   - Reader definition: "In the example, a person saves one coin each day. Define the word accumulation in one or two sentences using this example."
   - Reader summary: "Three study sessions lasted 20, 25, and 15 minutes. The student completed two practice problems in each session. Summarize only these facts in two sentences."
   - Habit coaching: "Synthetic stats: 5 of 7 days completed, current streak 2, no completion today. Suggest one modest action. Do not claim missing facts or change records."
4. Measure model load, time to first token, decode tokens/sec, peak memory if available, output correctness, responsiveness, cancel latency, temperature/battery after 10 repeated requests. Test screen background/reopen and playback/OCR interaction only after integration.
5. Pass targets from Offline_maker: warm first token <=3 s, >=8 tokens/sec, no crash/stall, useful accurate answers, tolerable heat, no inference network calls. Failure: try a smaller supported model once, otherwise defer. Do not infer device capability from model file size.

| Measure | Result |
|---|---|
| Device / SoC / RAM / free storage | Owner reports OnePlus 12R, around 16 GB RAM; official [OnePlus 12R specifications](https://www.oneplus.in/12r/specs) confirm Snapdragon 8 Gen 2 and 16 GB/256 GB variant. Free space and OS version not reported. |
| Runtime / model / quantization | Pending owner |
| Cold load and warm first token | Not measured |
| Warm tokens/sec | Not measured |
| Correctness / cancel / thermal / memory | Not measured |

## Integration design after acceptance
- Android Expo WebView currently uses an existing native plugin for podcast media and origin-checked message bridge. Extend with an optional native module only after matching the proven model/runtime; no WebGPU dependency. Native storage private to application, explicit download, checksummed immutable manifest and atomic partial->final rename, cancel/remove, disk preflight and licensing disclosure.
- Bridge exposes capability/status, opt-in download, cancel/remove, short explicitly initiated inference and cancel. No generic assistant/chat access or database access, no health/ledger, no tools/actions, no background inference. Reject untrusted origins, stale session IDs, concurrent inference or oversize payloads. Use native worker threads, cleanup on lifecycle/memory pressure, and one inference at a time.
- Only Reader selected-passage actions and deterministic Habit Coach input. No silent cloud fallback. Cache bounded by content hash + model/version + prompt version + token limits; no full-book input.
- Add native model tests, cancel/restart/error tests, network-isolation proof on owner's physical APK, model licensing checklist and reader/habit regressions. Offline core remains independently usable.

## Follow-up
Owner reported successful Gemma 4 E2B Gallery execution and authorized implementation, with metrics still pending. See [Phase 6 implementation candidate](OFFLINE_PHASE_6_IMPLEMENTATION.md).
