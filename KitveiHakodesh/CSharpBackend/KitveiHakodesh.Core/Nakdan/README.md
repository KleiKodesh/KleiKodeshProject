# Offline nikud: Nakdimon

Offline nikud for the Word add-in's Nakdan pane. The model runs in the Kitvei Hakodesh service
(ops `nakdanVowelize` / `nakdanWordOptions`, `NakdimonNakdan.cs`), never inside Word: Office loads
its own `onnxruntime.dll` into Word, and the ONNX wrapper binds to that copy by name, which crashed
Word (2026-12-01). The add-in reaches it with `KitveiHakodeshLib.Service.KitveiHakodeshNakdanClient`,
which owns the service only while a call runs. Without Kitvei Hakodesh installed the pane is online-only.

| File | Size | Lands in the service output as |
|---|---|---|
| `Nakdimon.int8.ort` | 5.5 MB | `Nakdan\Nakdimon.int8.ort`: the model, 8-bit weights, ORT format |
| `../OnnxRuntime/onnxruntime.dll` | built by CI | `onnxruntime.dll` beside the exe: the full ONNX Runtime 1.28.0, built from source with the static MSVC runtime (no VC++ redistributable) by `.github/workflows/onnxruntime-native.yml` (branch / release `onnxruntime-native`), shared with semantic search since 2026-12-08 (the minimal build below is no longer shipped) |

The managed wrapper comes from NuGet (`Microsoft.ML.OnnxRuntime.Managed` 1.28.0, Core csproj).
It works under native AOT (CI check 2026-12-01: 0 trim/AOT warnings, model loads and runs).

## The model

- Nakdimon by Elazar Gershuni, MIT license: https://github.com/elazarg/nakdimon
- Source: `nakdimon/data/Nakdimon.onnx` from the official release wheel `nakdimon-0.2.1-py3-none-any.whl`.
- Made smaller with ONNX Runtime's dynamic quantization (`quantize_dynamic`, `QuantType.QInt8`):
  20.3 MB -> 5.2 MB. Word accuracy on Nakdimon's own test texts (750 words, modern Hebrew):
  87.2% before, 87.3% after.
- Converted to ORT format with `python -m onnxruntime.tools.convert_onnx_models_to_ort`.
- SHA-256 of `Nakdimon.int8.ort`: `114d642db4dae8b885dace8034c3c1e2b0b2dcacd422eb3451034e6248a6ad5a`
- `NakdimonText.cs` ports the model's input/output tables from Python (hebrew.py, dataset.py).
  Checked: the C# output matches Nakdimon's Python on 746 of 748 test words (the 2 differ where
  Python's row splitting keeps a stale break position).

## The runtime

`microsoft/onnxruntime` left GitHub (404 on 2026-12-01). We forked the exact source of the
official 1.28.0 NuGet package (commit `da9b5e36`, tag `v1.28.0`) to
https://github.com/KleiKodesh/onnxruntime and built a minimal runtime that knows only this
model's operators (`--minimal_build --include_ops_by_config`, exceptions on, MinSizeRel).

- Release with the DLLs and the operator list:
  https://github.com/KleiKodesh/onnxruntime/releases/tag/nakdimon-minimal-1.28.0
- Checked: the same top choice as the official 1.28.0 runtime at all 4,480 test positions.
- A minimal build reads only ORT-format models. A new model version needs a new operator list
  (`nakdimon.ops.config`, from `convert_onnx_models_to_ort`) and a new build: run the
  `nakdimon-ort-build` workflow (.github/workflows/nakdimon-ort-build.yml).
- SHA-256 of `onnxruntime.dll` (win-x64): `944ac4bcae68c3fc30e0212a1474146f41d4790b01ff923739d41862506b0b76`

## Measured (2026-12-01)

- Speed on this PC: about 1,800 characters per second (Dicta online: about 1,000-1,200, plus
  the 10-second spacing Dicta asks for between requests). Word alternatives: 0.1-0.2 s.
- Accuracy on modern Hebrew is close to Dicta's; on rabbinic text and Aramaic Dicta's
  Rabbinic genre is better (not measured yet).
