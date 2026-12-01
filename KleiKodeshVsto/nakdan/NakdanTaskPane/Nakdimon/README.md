# Offline nikud: Nakdimon

Files the Nakdan pane uses to add nikud on the user's computer (no internet, no Dicta request).
All of them are copied beside the add-in (`Nakdimon\`) and ship with every release.

| File | Size | What it is |
|---|---|---|
| `Nakdimon.int8.ort` | 5.5 MB | The Nakdimon model, 8-bit weights, ONNX Runtime format |
| `win-x64\onnxruntime.dll` | 2.7 MB | Minimal ONNX Runtime 1.28.0, 64-bit Office |
| `win-x86\onnxruntime.dll` | 2.1 MB | Minimal ONNX Runtime 1.28.0, 32-bit Office |

The managed wrapper (`Microsoft.ML.OnnxRuntime.dll`, 0.2 MB) comes from NuGet
(`Microsoft.ML.OnnxRuntime.Managed` 1.28.0, see `packages.config`).

## The model

- Nakdimon by Elazar Gershuni, MIT license: https://github.com/elazarg/nakdimon
- Source: `nakdimon/data/Nakdimon.onnx` from the official release wheel `nakdimon-0.2.1-py3-none-any.whl`.
- Made smaller with ONNX Runtime's dynamic quantization (`quantize_dynamic`, `QuantType.QInt8`):
  20.3 MB -> 5.2 MB. Word accuracy on Nakdimon's own test texts (750 words, modern Hebrew):
  87.2% before, 87.3% after.
- Converted to ORT format with `python -m onnxruntime.tools.convert_onnx_models_to_ort`.
- SHA-256 of `Nakdimon.int8.ort`: `114d642db4dae8b885dace8034c3c1e2b0b2dcacd422eb3451034e6248a6ad5a`

## The runtime

`microsoft/onnxruntime` left GitHub (404 on 2026-12-01). We forked the exact source of the
official 1.28.0 NuGet package (commit `da9b5e36`, tag `v1.28.0`) to
https://github.com/KleiKodesh/onnxruntime and built a minimal runtime that knows only this
model's operators (`--minimal_build --include_ops_by_config`, exceptions on, MinSizeRel).

- Release with both DLLs and the operator list:
  https://github.com/KleiKodesh/onnxruntime/releases/tag/nakdimon-minimal-1.28.0
- Checked: the same top choice as the official 1.28.0 runtime at all 4,480 test positions.
- A minimal build reads only ORT-format models. A new model version needs a new operator list
  (`nakdimon.ops.config`, from `convert_onnx_models_to_ort`) and a new build: run the
  `nakdimon-ort-build` workflow (.github/workflows/nakdimon-ort-build.yml).

| | SHA-256 |
|---|---|
| `win-x64\onnxruntime.dll` | `944ac4bcae68c3fc30e0212a1474146f41d4790b01ff923739d41862506b0b76` |
| `win-x86\onnxruntime.dll` | `35e9a469bd8127cd02fda5fe37a45b29c4f337c3330060c828d16335e333f020` |

## Measured (2026-12-01)

- Speed on this PC: about 1,800 characters per second (Dicta online: about 1,000-1,200, plus
  the 10-second spacing Dicta asks for between requests).
- Accuracy on modern Hebrew is close to Dicta's; on rabbinic text and Aramaic Dicta's
  Rabbinic genre is better (not measured yet).
