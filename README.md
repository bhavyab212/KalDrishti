# KalDrishti · Multimedia Evidence Workstation

KalDrishti is a local-first Windows workstation for SUTRAM PS2. It preserves questioned media, runs scoped forensic checks, and produces a report an examiner can inspect and verify. It keeps **file integrity, whole-image synthesis, local edits, face manipulation, signed provenance, source context, and reference differences** separate.

## Install on another Windows PC

1. On the [Windows v0.1.0 release page](https://github.com/bhavyab212/KalDrishti/releases/tag/v0.1.0), download the x64 Setup EXE and its SHA-256 file. Compare the digest with `Get-FileHash -Algorithm SHA256 .\KalDrishti-Setup-0.1.0.exe`.
2. Run the installer, open KalDrishti from Start, and add a still image in **Cases**. The installer includes the CPU runtime for import, integrity, supported offline C2PA checks, classical image diagnostics, reference comparison and reports. It does not need Node or Python installed for those tasks.
3. Optional AI screening setup is below. The app reports missing model profiles as unavailable. In Windows 11 the packaged Explorer entry is under **Show more options**. You can always import directly inside the app.

Windows 11 x64 is the supported setup target. The release executable is unsigned. Install only the copy from this repository after checking its digest. Keep private evidence and API credentials in your own workspace.

## Enable AI screening on the installed app

Download and extract the [matching source ZIP](https://github.com/bhavyab212/KalDrishti/archive/refs/tags/v0.1.0.zip). Install CPython 3.12 x64 with the Windows `py` launcher, and PowerShell 7. Open PowerShell in the extracted folder and run:

~~~powershell
pwsh -NoProfile -File ./scripts/setup-models.ps1 -Scope quick
~~~

The command creates separate Python environments, downloads Smaug and SwinV2 from pinned model revisions, checks SHA-256 and generates `model-library\manifest.json`. Expect about 1.6 GiB of model files, plus Python environments and temporary/cached downloads. Use `-Scope synthesis` to also provision Detectra, Community Forensics and dima806 ViT for the extended whole-image checks. Use the default CPU configuration first. `-Device cu124` selects CUDA wheels for a compatible NVIDIA driver and GPU.

In the desktop app use **Settings → Model library → Choose manifest** and select the generated file. Keep the extracted folder in place because the generated manifest stores its local paths. After moving the folder, recreate the virtual environments and regenerate the manifest. Local inference can run without network after provisioning.

The automated setup covers five whole-image profiles. The DinoLizer, TruFor, MVSS-Net, DFD-HR and SBI adapters require separately obtained compatible model files and upstream components. A reviewed local pack can be installed with [install_model_pack.py](./install_model_pack.py) and [the manifest format](./MODEL-PACK-FORMAT.md). These specialist models are not bundled in the release. Native video and synthetic speech research requires separate integration and validation.

## Build from source

Prerequisites: Windows 11 x64, Node.js 24 and npm 11, CPython 3.12 x64, PowerShell 7, and network for the first install.

~~~powershell
npm ci
pwsh -NoProfile -File ./scripts/build-runtime.ps1
npm run build
.\Launch-KalDrishti.cmd
~~~

To create the Windows installer, run `npm run package:win` after provisioning the base runtime. Use the tray menu to quit another KalDrishti instance before switching builds. To run the tests with the provisioned worker:

~~~powershell
$env:KALDRISHTI_TEST_PYTHON = (Resolve-Path .\runtime\python.exe).Path
npm test
node --test tests/media-forensics.mjs
npm run test:desktop
~~~

## Supported examination paths

| Route | Coverage |
|---|---|
| Quick Analysis | One still image. Integrity and offline credentials, with whole-image Smaug, SwinV2 and W4 when configured. |
| Forensic cases | Preserved evidence, per-item checks, notes and reports. Classifier or map availability depends on installed profiles. |
| Video / audio / documents | Sampled video frames and structural diagnostics, including supported PCM WAV. Sampled coverage does not represent the entire clip. |
| Provenance | Offline C2PA and supplied sidecars where supported. An absent or untrusted credential has limited evidentiary meaning. |
| Optional online source context | Serper text/news, Brave text and separate image Web Detection when configured. Review the exact request and interpret returned links as leads. |

## Work an investigation

1. Create a **Case** and record the specific question, for example whether a region of a submitted image differs from a known earlier copy. Keep the alleged date and source separate from what you know independently.
2. Import a questioned image, clip, or supporting item. A preserved original and its SHA-256 anchor the case. Previews, transcodes and crops are separate working views.
3. Add a known reference if available. For still-image comparison, select it explicitly and inspect registration coverage, original/reference views, and the difference overlay. Review benign explanations such as crop, resize, color change and recompression.
4. Run **Forensic analysis** and use **Live analysis** or the case view to monitor checks. The record distinguishes completed, unavailable, inapplicable, inconclusive, failed and cancelled work. Read the method and coverage beside a score. A high local response marks a region for review.
5. Open **Provenance** to examine credential presence, signature, file binding and signer trust. An optional PEM trust anchor is an examiner policy choice. An absent credential is a coverage result. Tool strings or PNG metadata can be altered and are marked as clues.
6. For context research, configure Serper in **Integrations**. Preview the exact text/news query, then submit it if appropriate. A separate image provider may transmit selected image bytes when explicitly approved in the app. Save candidate URLs, note the retrieval time and compare actual reference media before promoting a lead. Keep claims about the depicted event separate.
7. Review findings, add examiner notes and export the report. Keep the JSON, HTML and SHA-256 manifest together. Include originals and artifacts only when needed. Verify the package before sharing. Store cases in the configured workspace and preserve historical run records.

Examples of valid findings are “The preserved copy matches the intake digest,” “A local detector responded in the highlighted area,” “A supplied reference aligned over part of the image and differences were measured,” and “The available checks are inconclusive.”

## Verify installation and troubleshoot

~~~powershell
npm test
npm run test:desktop
node scripts/check-models.mjs .\model-library\manifest.json image.jpg portrait.jpg screen,swin
~~~

Run the last command with real local fixture paths. The desktop test uses a separate workspace and exercises the current app. Keep benchmark reruns and any provider calls separate from a clean install smoke test. A light reviewer's check is to open a public fixture, inspect its hash, run one detector if installed, and verify the resulting report package. For an offline install, provision dependencies on a connected machine or use the packaged build.

| Symptom | Check |
|---|---|
| Model unavailable | Matching pack, generated manifest, the interpreter path and matching file hashes. Reprovision a moved pack with the helper. |
| CUDA not detected / memory exhausted | Use the profile's CPU setting if supported. Re-check the venv's Torch device, matching wheel and the active job's memory. Record CPU fallback in results. |
| Poor overlay or no detected face | Review resolution, angle, crop and recompression. Keep the finding inconclusive when coverage is inadequate. |
| Video seek or decoding issues | Verify the decoder and container support. Report actual sampled times and gaps. |
| Credentials absent or untrusted | Check the preserved bytes, a supplied sidecar if available and the active trust policy. The offline reader has limited remote/revocation coverage. |
| Search provider fails or returns nothing | Verify configured key, request budget and query. Preserve the provider error or empty result. |
| App opens an older window | Quit the existing instance from the tray and launch the submitted folder or matching tagged build. |
| Source ZIP too large | Use an explicit tracked-file allowlist and review it. Package checkpoints and datasets separately as licenses allow. |

## Repository map and release handoff

| Item | Role |
|---|---|
| `src/` | Electron main and preload, renderer, data store, provider clients, run and export UI. |
| `worker/` | Python analysis entry point, image methods and multimedia structural or sampled routes. |
| `scripts/`, `build/`, `tests/` | Runtime provisioning, packaging, and verification. |
| `package.json`, `package-lock.json` | Node stack and reproducible npm install. |
| `requirements*.txt`, `install_model_pack.py` | Python feature layers and verified pack provisioning. |
| `model-library/`, `runtime/` | Provisioned locally. Exclude from the lightweight source ZIP. |

## Project documentation

- [Detailed technical report and full workflows (PDF)](./docs/KalDrishti-Project-Documentation-Full-Workflows.pdf)
- [Editable technical report (DOCX)](./docs/KalDrishti-Project-Documentation-Full-Workflows.docx)
- [Interactive forensic workflow](./docs/forensic-case-workflow.html) (download and open in a browser)
- [Slide-generation prompt pack](./docs/KalDrishti-SUTRAM-ImageGen-Prompts.txt)

The report distinguishes current source, benchmark measurements and planned work. The source ZIP excludes generated builds, installed packages, model weights and private evidence. Use the Releases page for the packaged Windows installer.
