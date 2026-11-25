# KalDrishti workstation internals

This guide describes the Windows source tree and the checks that ship in the v0.1.0 workstation. For installation, model provisioning, and the screen walkthrough, see the [README](../README.md).

## Application and data flow

| Layer | What happens there | Code |
| --- | --- | --- |
| Desktop interface | The dashboard, case wizard, evidence viewers, analysis queue, and documentation and inspection report views present workspace records and artifacts. | [Renderer](../src/renderer.tsx), [case workspace](../src/case-workspace.tsx), [case report](../src/case-report.tsx) |
| Desktop bridge | The renderer calls a preload API. Electron main handles file pickers, workspace operations, shell launch routing, and PDF output. | [Preload](../src/preload.ts), [main](../src/main.ts), [contracts](../src/contracts.ts) |
| Workspace | SQLite stores cases, runs, settings and related records. Preserved originals and worker artifacts remain in workspace folders. Windows uses the app-data workspace by default. | [Store](../src/store.ts) |
| Planner and execution | The check catalog evaluates compatibility per item. The workspace schedules work, tracks outcomes, and dispatches model or diagnostic work to Python. | [Catalog](../src/analysis-catalog.ts), [worker client](../src/worker-client.ts), [Python worker](../worker/analyze.py) |
| Provenance and source review | The credentials service evaluates available signed manifests. Separately, a source search is prepared for review before it can contact a configured provider. | [Credentials](../src/c2pa-service.ts), [generator metadata](../src/generator-provenance.ts), [source search](../src/source-service.ts) |

### Intake, plan, and execution

1. A case gives each item a role. A questioned file is the object of examination. A reference is an examiner-supplied comparison candidate and retains its own evidence identity and hash. The workspace preserves copies, verifies their hashes, and creates previews or keyframes where decoding permits.
2. A **Quick** run targets a single still image. It plans integrity and image inspection, C2PA, Smaug, SwinV2, and synthesis aggregation. A **Forensic** run plans checks for selected items and evaluates whether each needs a compatible media type, a selected reference, or installed model files.
3. The worker reads the preserved exhibit or its selected derivatives. Results link back to the run, task, evidence, and produced artifacts. Task state records whether a measurement completed or why it did not. Time spent in the queue and examination coverage are distinct.
4. Resolved means the app has a terminal task state. Review failures, unavailable dependencies, inapplicable work, and cancellations alongside completed results. **Retry unfinished**, where available, targets retryable work. A case can retain previously finished runs for comparison.
5. Examiners can inspect the original and artifacts, add task observations and case notes, record a disposition, and export. The stored analyst rationale explains which findings support the decision and what remains unresolved.

### Intake limits and media-specific coverage

| Media | Intake formats | Examination available in this release |
| --- | --- | --- |
| Image | JPG, JPEG, PNG, WebP. A 60 MiB file limit applies. | Byte integrity, metadata and credentials, local diagnostics, provisioned still-image detectors, and optional still-to-still comparison. |
| Video | MP4, MOV, AVI, MKV, WebM. | Container and stream details when readable, sampled keyframes, timing and motion diagnostics, and applicable image checks on sampled frames. Decoder support depends on the file and runtime. |
| Audio | WAV, MP3, FLAC, OGG, M4A. | File and container inspection. Decodable PCM WAV supports additional signal diagnostics. |
| Supporting files | PDF, DOCX, TXT, MD. | Byte preservation and limited document structure or text metadata where applicable. |

A 250 MiB file limit applies to supported non-image files. Import and successful playback or analysis are distinct. See the [media diagnostics](../worker/media_forensics.py) and [compatibility rules](../src/analysis-catalog.ts) for the exact paths.

## From method to finding

### Whole-image synthesis

The five provisionable image synthesis profiles use different preparation and scoring paths. **Smaug** uses three 528 px crops and a mean logit. **Haywood Sloan SwinV2** is a 256 px hierarchical classifier. **Detectra** and **Community Forensics** use 384 px center crops. **dima806 ViT** is a 224 px classifier. Individual tasks retain their outputs so an examiner can check disagreement.

| Blend | Inputs | Role |
| --- | --- | --- |
| W4 | 0.70 × Smaug + 0.30 × SwinV2 | Primary synthesis screening in Quick and Forensic analysis |
| W1 | 0.50 × dima806 + 0.50 × mean(SwinV2, Detectra, Community Forensics) | Additional synthesis cross-check in Forensic analysis |

A blend requires every named input. The implementation uses a screening cutoff of **0.50**. W4 is inconclusive when an input is missing, its two component decisions disagree, or an available W1 disagrees with W4 at the cutoff. A W1 with missing inputs remains unavailable. Each score is uncalibrated and reports the branch's response to whole-image synthesis.

### Face crops and local edits

- **YuNet** proposes regions for face manipulation checks. With compatible packs, **DFD-HR** and **SBI** independently score the crops. Read the response per region and per method. The boxes indicate what was examined.
- **DinoLizer** highlights regions that respond to its generative-edit model. **TruFor** and **MVSS-Net** produce specialist manipulation responses. Keep the original and artifacts together when reviewing boundaries, noise, edges, and false-positive explanations.
- **Residual, FFT, and JPEG diagnostics** visualize local or spectral structure and recompression differences. Camera processing, normal textures, rescaling, or messaging-app compression can contribute to an apparently unusual response.
- **SIFT reference alignment** matches features and estimates a robust registration for two still images. It measures differences in the valid overlap and can abstain when the match is weak or coverage is poor. If two images are materially different viewpoints, document the poor fit and seek a better reference.

### Provenance and source attribution

C2PA exposes the signer, asset binding, available assertions, and trust outcome where supported. Presence, successful cryptographic validation, and trust under the configured policy are distinct. A missing manifest or an untrusted signer leaves a different evidentiary question open than a failed asset binding. A generated-by assertion is meaningful in the context of its signer and validation state. Unsigned XMP or application metadata remains a clue about possible processing.

Online searches are optional. The workstation prepares an outgoing request and presents its destination and payload. The examiner chooses whether to send. Providers differ in which query or image data they receive. Save candidates as leads and attach an independently acquired reference when appropriate. Describe the observed relationship, publication context, date uncertainty, and the search's coverage in the report.

### Video and audio boundaries

Frame-level model outputs apply to the examined samples. Review timing and motion as separate observations and record which frames or intervals support the finding. Codec changes, scene cuts, re-encoding, or dropped samples can affect temporal diagnostics. A playable file can have limited analysis coverage if optional checks cannot run.

For PCM WAV, basic signal diagnostics describe the decoded waveform. Other supported audio formats may expose container details. Dedicated synthetic-speech detection and native clip-level deepfake inference remain research tracks.

## Examination outputs

| Output | When to use it | How to review it |
| --- | --- | --- |
| Quick report | Preserve the details of a one-image screen | Check file identity, model disagreement, and screening scope before escalating to a case. |
| Full report | Review the case examination | Read the scope, custody, evidence, findings, alternatives, and disposition. Use Inspection to see the supporting artifact for each claim. |
| PDF | Share a readable snapshot | Check the date, state, disposition, and any limits shown in the document. |
| Report package | Move or independently inspect a run | Preserve the folder structure. Open its index.html, and use report.json with its adjacent manifest.json to verify the listed files. For case restoration, export with evidence included. |

A package manifest checks the files it enumerates for size and digest. Keep the original export unchanged when sharing it for independent verification. Record the examiner's own reasoning in the workspace before export.

## Verification resources

- [Interactive forensic workflow](./forensic-case-workflow.html) · download and open locally to pan and zoom.
- [Workflow coverage notes](./forensic-workflow-coverage.md) · investigation paths and boundaries.
- [Technical project report](./KalDrishti-Project-Documentation-Full-Workflows.pdf) · evaluation cohorts, measurement boundaries, and research roadmap.
- [Workspace tests](../tests/workspace.mjs), [media tests](../tests/media-forensics.mjs), [C2PA tests](../tests/c2pa.mjs), and [desktop smoke test](../tests/desktop.mjs).
