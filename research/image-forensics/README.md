# KalDrishti image model testing and scoring

A local terminal tool for comparing the image models installed on this Windows machine. It takes one folder of AI-generated images and one folder of real photographs, evaluates each selected model independently, and writes a report for the exact files scored.

This first version is **still images only** and evaluates **whole-image AI-generation screening**. It does not test video, face-swap localization, image-edit localization, identity matching, provenance, or source attribution. Those need different models and evaluation sets.

## What it does

- Lists image models already installed for the KalDrishti app and shows whether their files are ready.
- Lets you select one or more models, then scores every usable image independently with each model.
- Takes local folder paths. Image bytes and model weights are not sent to a server or copied into the report.
- Calculates accuracy, balanced accuracy, AI precision/recall, real-image specificity, F1, ROC-AUC, average precision, and confusion counts.
- Records each input file's SHA-256, model file hashes, score, threshold, predicted class, processing time, and any prediction error.
- Excludes unreadable files, repeated byte-identical files, and identical bytes found in both label folders. The exclusion list is written to the report.
- Writes `summary.json`, `model_summary.csv`, `predictions.csv`, `skipped_files.csv`, and a human-readable `README.txt` into a new timestamped run directory.
- Allows installing a compatible model folder that you already have on disk, or registering it by reference. No network download is performed.

## Run it

Open PowerShell and move into the project:

```powershell
cd D:\KalDrishti
```

List the app's installed image models and any additional registered models:

```powershell
py -3.12 -m model_testing_and_scoring models list
```

Start the guided terminal prompts for the AI folder, real folder, and model selection:

```powershell
py -3.12 -m model_testing_and_scoring interactive
```

Or run directly with folder paths and model IDs copied from `models list`:

```powershell
py -3.12 -m model_testing_and_scoring run `
  --ai-folder "D:\datasets\synthetic-images" `
  --real-folder "D:\datasets\camera-images" `
  --models image_aigi,image_aigi_swin,image_aigi_commfor `
  --device auto
```

PowerShell uses the backtick shown at the ends of lines for command continuation. The same command may be entered on one line. Use `--device cpu` to force CPU inference or `--device cuda` to require a usable CUDA GPU. `auto` selects CUDA when PyTorch can use it, otherwise CPU.

Use `--threshold 0.5` only when you intentionally want to apply the same decision threshold to every selected model. By default, each model uses its registered threshold. Scores are detector outputs; they are **not calibrated probabilities of authenticity**. Choose a threshold on a separate validation set before making operational decisions. Do not tune the threshold on the same folders and then present those results as an independent evaluation.

For a small exploratory run, `--limit-per-class 100 --seed 42` selects a reproducible random subset of file paths before image validation and hashing. Duplicate checks apply within that selected sample. Do not use a capped run to make final performance claims; use an uncapped run when you need full-folder validation and duplicate auditing.

The optional launcher passes its arguments through to the same CLI:

```powershell
.\model_testing_and_scoring\Run-ImageEvaluation.ps1 interactive
```

## Folder layout

Subfolders are allowed. Put generator names or collection names below the AI folder when you want their scores visible as separate groups in `summary.json`:

```text
synthetic-images\
  stable-diffusion\
  midjourney\
  flux\
camera-images\
  phone-camera\
  dslr\
```

The tool accepts common still image formats: JPEG/JFIF, PNG, WebP, BMP, and TIFF. Animated images are not representative of the still-image task and should be converted into a deliberate still-image evaluation set first. Keep the two classes mutually exclusive and use files that were not used to train or select these models. The tool hashes exact file bytes; it does not detect visually similar re-encodes.

## Model selection and adding a model

Models installed with the KalDrishti app are discovered from `python/model_manifest.json` and `%LOCALAPPDATA%\KalDrishti\models`. The video model is intentionally omitted. The evaluator checks the manifest's expected sizes and SHA-256 values before loading an app model. It uses each model alone; it does not run the app's ensemble or consensus logic.

To install a compatible Hugging Face image-classification folder you already have, use `models install`. It copies only `config.json`, `preprocessor_config.json`, and `model.safetensors` into `.local/models/<id>`, then adds that model to the selection menu. The exact configured label meaning AI-generated is required:

```powershell
py -3.12 -m model_testing_and_scoring models install `
  --id my_image_model `
  --name "My image classifier" `
  --source-path "D:\models\my-image-model" `
  --adapter hf-image-classifier `
  --positive-label FAKE `
  --license "MIT" `
  --source "https://huggingface.co/owner/model" `
  --revision "<commit-hash>"
```

If you prefer not to copy a large model, `models register` records an existing local model folder by path instead:

```powershell
py -3.12 -m model_testing_and_scoring models register `
  --id my_image_model_ref `
  --name "My image classifier" `
  --path "D:\models\my-image-model" `
  --adapter hf-image-classifier `
  --positive-label FAKE
```

Use the exact spelling shown by the model's `config.json` `id2label`; labels are matched without case sensitivity. Check the model card and license before evaluation. The current safe adapters use local-only model loading, reject remote model code, and load Safetensors rather than Python pickle checkpoints. Do not rename class labels to make an incompatible model appear compatible.

The `community-forensics-384` adapter is specifically for the Community Forensics ViT-S/16 384 Safetensors checkpoint. It is not a generic model adapter. There is no adapter yet for arbitrary architectures or plain `.pt` / `.pth` files.

Registered model metadata lives in `.local/custom_models.json`, which is ignored by Git. Installed user model artifacts live under `.local/models/`; models registered by reference stay in the directory you registered. Set `KALDRISHTI_MODELS_DIR` before running the tool only if the app's model cache is in a different location.

## Understanding the report

- **Balanced accuracy** weights AI recall and real-image specificity equally, which helps when folder sizes differ.
- **Precision (AI)** answers: among images called AI-generated at this threshold, how many in this folder were labeled AI-generated?
- **Recall (AI)** answers: among AI-generated images in this folder, how many did the model flag?
- **Specificity (real)** answers: among real images in this folder, how many did the model leave unflagged?
- **ROC-AUC** and **average precision** evaluate score ordering across thresholds; they do not pick a deployment threshold.
- The confusion counts expose false alarms on real images and AI images the model missed.
- Per-image results and hashes let you trace each score back to the evaluated file.
- Group metrics appear for AI/real subfolder names, but small groups can produce unstable numbers.

These numbers describe only this dataset, collection process, model versions, preprocessing, and threshold. Test both classes across image generators, camera sources, image sizes, edits, and compression conditions that match expected use. Keep an untouched holdout set. A detector's high score cannot establish that an image is fake; a low score cannot establish that it is genuine.

## Dependencies

The tool uses Python 3.12 by default. Install dependencies into the Python environment used to run it:

```powershell
py -3.12 -m pip install -r model_testing_and_scoring\requirements.txt
```

The requirements include PyTorch and TorchVision. GPU inference requires a PyTorch build compatible with the installed NVIDIA GPU and driver; otherwise choose CPU. This command installs libraries only; it does not download any model weights. Model folders must already exist locally.

## Local data and generated files

Evaluation results default to `model_testing_and_scoring\runs\<run-id>`. Those CSV files contain source file paths and hashes, so keep the report folder private when the image locations are sensitive. No source image is copied into that folder. `.local\` stores installed model artifacts and user model registrations. Both `.local\` and `runs\` are ignored by Git.
