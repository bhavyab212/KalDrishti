<p align="center">
  <img src="./docs/readme-banner.svg" alt="KalDrishti · Digital Forensics Workstation · Preserve, Examine, Report" width="100%">
  <a href="https://github.com/bhavyab212/KalDrishti/releases/tag/v0.1.0"><strong>Download v0.1.0</strong></a> &nbsp;·&nbsp;
  <a href="#install-on-windows"><strong>Install</strong></a> &nbsp;·&nbsp;
  <a href="#add-detector-models"><strong>Add models</strong></a> &nbsp;·&nbsp;
  <a href="#screen-by-screen"><strong>App walkthrough</strong></a> &nbsp;·&nbsp;
  <a href="#benchmark-results"><strong>Benchmark results</strong></a> &nbsp;·&nbsp;
  <a href="#learn-to-read-a-result"><strong>Learn the results</strong></a> &nbsp;·&nbsp;
  <a href="#build-from-source"><strong>Build from source</strong></a>
</p>

# KalDrishti

KalDrishti is a local Windows workstation for multimedia evidence authentication. Screen an image, preserve several exhibits in a case, review the findings and their supporting artifacts, and export the examiner’s record. Built for **SUTRAM 2026 PS2 · Multimedia Evidence Authentication, Deepfake Detection and Provenance Analysis**.

[![KalDrishti dashboard with case and run counts, system status, and quick actions](./docs/screenshots/01-dashboard.png)](./docs/screenshots/01-dashboard.png)

*The walkthrough uses nine captures from the app and Windows Explorer. Dark redactions cover identifying details in the public copies. Select an image to inspect it at full size.*

## Start with a task

| I want to… | Start here | What I can review |
| --- | --- | --- |
| Screen one still image for whole-image synthesis | **Quick Analysis → Choose File** | Screening result, model agreement, SHA-256, and available Content Credentials |
| Examine an image, video, or other supported exhibit in a case | **Cases → New Case** | Evidence register, applicable checks, artifacts, custody events, and a findings record |
| Compare a questioned still with an earlier copy | **Case → Add Reference**, then **Run Forensic Analysis** | Registration, valid overlap, and a measured-difference exhibit where alignment succeeds |
| Revisit a finished or interrupted run | **History → Open** | Run details, coverage, and completed results |
| Review and share an examination | **Case → Full Report** | Scope, findings, exhibits, limitations, examiner disposition, and export |

## Install on Windows

### Install the desktop app on a fresh PC

1. On **Windows 11 x64**, download the [installer](https://github.com/bhavyab212/KalDrishti/releases/download/v0.1.0/KalDrishti-Setup-0.1.0.exe) and its [SHA-256 file](https://github.com/bhavyab212/KalDrishti/releases/download/v0.1.0/KalDrishti-Setup-0.1.0.exe.sha256) from the [v0.1.0 release](https://github.com/bhavyab212/KalDrishti/releases/tag/v0.1.0). Save both into the same folder.
2. Open PowerShell in that folder and compare the two values below. They must match, ignoring letter case. The current installer is unsigned, so Windows may display an unknown publisher. If either download is missing or the checksum differs, get a new copy from the release before running it.

   ```powershell
   (Get-FileHash .\KalDrishti-Setup-0.1.0.exe -Algorithm SHA256).Hash
   (Get-Content .\KalDrishti-Setup-0.1.0.exe.sha256 -Raw).Trim() -split "\s+" | Select-Object -First 1
   ```

3. Run the installer, then open **KalDrishti** from Start. The packaged CPU runtime supports case creation, hashing, metadata and credential inspection, classical diagnostics, still-image comparison, and report generation without a separate Node or Python installation.
4. Follow [Add detector models](#add-detector-models) to turn on ML screening. Download model files once for each machine and keep their manifest on that machine. Core evidence processing and provisioned model inference run locally. Online source lookup is an explicit action in a case.

### Launch from Windows Explorer

Right-click a supported still image and choose **Analyse with KalDrishti → Quick Analysis** or **Forensic Case Analysis**. If the command is absent from the first Windows 11 menu, look under **Show more options**. The packaged installer registers the classic submenu.

[![Windows Explorer submenu with Quick Analysis and Forensic Case Analysis](./docs/screenshots/09-explorer-menu.png)](./docs/screenshots/09-explorer-menu.png)

## Try the sample case

### What disappeared from the car photo?

These two published versions show the same 1958 Wartburg 313/1 Sport Coupé on display. Compare the area around the front wheel, then run the pair through KalDrishti to see where it measures a difference.

| Questioned photo | Reference photo |
| :---: | :---: |
| [![Questioned photo of a red Wartburg with the display placard removed](./docs/sample-case/wartburg-questioned.jpg)](./docs/sample-case/wartburg-questioned.jpg) | [![Reference photo of the same red Wartburg with a display placard in front of the front wheel](./docs/sample-case/wartburg-reference.jpg)](./docs/sample-case/wartburg-reference.jpg) |
| [Download questioned JPEG](./docs/sample-case/wartburg-questioned.jpg?raw=1) | [Download reference JPEG](./docs/sample-case/wartburg-reference.jpg?raw=1) |

Photograph by **Klaus Nahr**. Retouch by **NearEMPTiness**. The source JPEGs are included as published, with local filenames for this example. [Photo credits, edit notes, and CC BY-SA 2.0 license](./docs/sample-case/README.md)

1. Open **Cases → New Case** and name it **Wartburg photo comparison**.
2. Add the questioned JPEG as **Questioned Media** and the reference JPEG as **Reference Copy**. Select it as the comparison reference.
3. Choose **Run Forensic Analysis**, then open **Findings → SIFT reference alignment**. Compare the two aligned images and inspect the measured-difference overlay.
4. Open **Full Report** to review the scope, exhibit, and limitations. To practice verifying an export, save the report package and open its `report.json` from **Cases → Verify Report Package**.

The reference comparison runs without ML weights.

<details>
<summary><strong>Reveal the measured finding</strong></summary>

![KalDrishti difference overlay highlights the removed display placard by the car’s front wheel](./docs/sample-case/wartburg-difference-overlay.jpg)

The difference concentrates at the **display placard in front of the front wheel**, visible in the reference and absent from the questioned copy. The worker aligned the pair across **100% of its 1,600 × 927 comparison grid**, with **1,850 matching points** supporting the alignment. The overlay shows where pixel values changed. The published retouch notes document what was removed. [Comparison and source notes](./docs/sample-case/README.md)

</details>

## Screen by screen

### 1 · Quick Analysis

In **Quick Analysis**, select a JPG, PNG, or WebP. The results show the preserved file details, a media viewer, Metadata, C2PA, SHA-256, and the outcome of each check. With the Quick profiles installed, Smaug and Haywood Sloan SwinV2 evaluate the image and the app displays their W4 screening score where available.

The example below shows **Inconclusive** because the two models disagree. Read each component result before using **Re-run Analysis**, **Export Report**, or **Add to Case** to investigate the same evidence further. A 29.6% W4 score is a model blend on a screening scale. It does not estimate the probability that the image is fake.

[![Quick Analysis showing an inconclusive assessment, conflicting synthesis checks, and file integrity details](./docs/screenshots/05-quick-analysis.png)](./docs/screenshots/05-quick-analysis.png)

### 2 · Cases and evidence intake

**Cases** shows the investigation list with search, status filters, priority, progress, and list or grid view. Open **New Case** to enter the case details, assign evidence roles, optionally record team information, and review the summary before creating it. Team entries describe local case responsibilities.

[![Cases list showing remaining work, evidence counts, category and priority on each case](./docs/screenshots/02-cases.png)](./docs/screenshots/02-cases.png)

In the case workspace, **Add Evidence** imports questioned media and **Add Reference** imports an examiner-supplied comparison file. Each item gets its own evidence record and SHA-256. **Overview** shows case activity and investigation progress. The **Evidence**, **Analysis**, **Findings**, **Timeline**, **Notes**, and **Reports** tabs open the corresponding records.

[![Case overview showing the investigation pipeline, questioned and reference evidence, and recent activity](./docs/screenshots/03-case-overview.png)](./docs/screenshots/03-case-overview.png)

### 3 · Analysis plans, live status, and history

Choose **Run Forensic Analysis** on the case. The app builds its check plan from the selected evidence, its media type, available comparison material, and the configured model library. In **Live Analysis**, follow planning, preparation, check execution, and reviewing. Expand a check to see its status and details. Use **Cancel Run** when you need to stop the queue.

[![Live Analysis showing a running check, queued models, per-check timing, run details, and local resource use](./docs/screenshots/07-live-analysis.png)](./docs/screenshots/07-live-analysis.png)

Open **History** to search or filter runs by date, type, or status. Use **Open** on the run you want to review. Completion counts describe resolved checks. Review individual statuses to distinguish successful measurements from skipped, unavailable, or cancelled work.

[![Analysis History listing both Quick and Forensic runs with check counts and progress](./docs/screenshots/08-analysis-history.png)](./docs/screenshots/08-analysis-history.png)

### 4 · Findings, provenance, and source leads

Open **Findings** or the report’s **Inspection** view. Select the evidence item, inspect the original, and enable **Regions** or a derived overlay where one exists. **Model Results**, **Forensic Visuals**, **Metadata**, and **Observations** let you trace a finding to its basis. A box identifies an evaluated face crop, a heatmap identifies the model response area, and an aligned difference map compares only the valid overlap. Scores from different methods use their own scales.

[![Report Inspection with face crop boxes, per-method findings, linked evidence, and examiner disposition controls](./docs/screenshots/06-report-inspection.png)](./docs/screenshots/06-report-inspection.png)

- **SHA-256** checks that preserved bytes match the recorded fingerprint. Hashes do not establish who created the file.
- **C2PA / Content Credentials** inspects an embedded manifest or an examiner-supplied sidecar and reports signature, asset binding, and signer trust where available. Missing credentials leave provenance open. Unsigned generator labels in metadata are leads.
- **Source lookup**, available through a configured integration, can use Serper text or news search, Brave text search, or Google Cloud Vision image lookup. Review the destination and payload before sending. Text requests send the displayed query. Image lookup sends the selected image bytes. Assess candidate URLs and preserve a reference before claiming a connection.
- **Timeline, Notes, and Disposition** hold the investigation record. Record the specific method, region or observed interval, meaningful alternative explanations, and the reason for your decision.

### 5 · Report and export

Open **Full Report → Documentation** for the executive summary, examination scope, evidence register, custody records, methods, supporting findings, limitations, disposition, and manifest. Switch to **Inspection** to examine evidence and record the disposition. Use **Save Draft** for work in progress or **Confirm & Mark Reviewed** when you have documented the rationale.

[![Full Forensic Examination Report showing the draft status, nine-section contents, and validation panel](./docs/screenshots/04-report-documentation.png)](./docs/screenshots/04-report-documentation.png)

Use **Export PDF** for the readable report. Use **Export report** on the case workspace to create a folder containing `index.html`, `report.json`, and `manifest.json`. Keep these files together. **Cases → Verify Report Package** checks the listed files when you select the exported `report.json`. To restore a local case using **Cases → Import Case**, export with original evidence and artifacts included.

## Benchmark results

The published research evaluates **nine image claims**, with **3,983 distinct evaluated sample IDs** and **50,756 recorded prediction rows** in the case-specific run. One sample can produce several prediction rows. The video study used **72 locked test clips** and the audio study used **144 held-out audio examples** across their respective tasks. The chart below uses only files that could be matched between the two image studies. [Image dataset cards](./research/image-forensics/reports/case_specific_image_forensics_20261208_234803/dataset_cards.md) · [Video report](./research/video-forensics/report.md) · [Audio report](./research/audio-forensics/report.md)

### Same-file image comparison

![Phase B to case-specific balanced accuracy rises 2.8 points for Forensic whole-image detection, 0.9 for Quick, 7.6 for face crops and 9.1 for SAGI-D partial edits. Conventional tampering declines 0.6 points.](./docs/research-figures/phase-b-matched.png)

| Claim and methods | Matched files | Balanced accuracy | Positives caught | Controls falsely flagged |
| --- | ---: | ---: | ---: | ---: |
| Whole-image synthesis · W-X → Forensic ensemble | 713 | 95.0% → **97.9%** | 319 → **341** of 353 | 1 → 3 of 360 |
| Whole-image synthesis · W-X → Quick ensemble | 713 | 95.0% → **95.9%** | 319 → **334** of 353 | 1 → 10 of 360 |
| Face crops · DFD-HR → GenD-based ensemble | 323 | 77.6% → **85.2%** | 118 → **120** of 157 | 33 → **10** of 166 |
| Partial edits · P4 → sliding-window DinoLizer | 381 | 83.7% → **92.9%** | 130 → **169** of 187 | 4 → 9 of 194 |
| Conventional edits · T6 → TruFor | 489 | **81.7%** → 81.1% | 241 → 237 of 324 | 18 → 18 of 165 |

The chart computes percentage-point changes from the unrounded scores. Face screening reduced false alarms most clearly. Whole-image screening and DinoLizer caught more positives, with a rise in false alarms. The DinoLizer result applies to **SAGI-D**. It reached **85.0%** on the combined SAGI-D and MagicBrush holdout, where MagicBrush alone contributed 61 false alarms among 102 controls. Accuracy for a binary flag and accuracy for a drawn region require separate measurements. [Matched comparison CSV](./research/image-forensics/matched_phase_b.csv) · [Phase B report](./research/image-forensics/historical/phase-b/report.md) · [Case-specific findings](./research/image-forensics/ARCHIVE.md)

### What transferred to a different cohort?

![Quick ensemble balanced accuracy was 95.7% externally and 76.2% on the custom replay. CommFor was 97.4% externally and 66.7% on the custom replay.](./docs/research-figures/cohort-transfer.png)

The same frozen Quick recipe caught **297 of 315** positives with **4 of 135** controls falsely flagged on the external set. On the 16-image replay it caught **6 of 9** positives and falsely flagged **1 of 7** controls. The earlier Smaug plus trusted C2PA recipe caught **7 of 9** with **0 of 7** false alarms in that small cohort. The replay used saved model outputs and the recipe calibrated before it saw the 16-image cohort. [External leaderboard](./research/image-forensics/reports/case_specific_image_forensics_20261208_234803/leaderboards.csv) · [Replay counts](./research/image-forensics/custom16_aggregate.csv)

<details>
<summary><strong>Other image claims and what their tests support</strong></summary>

| Claim | Measured result | How to read it |
| --- | --- | --- |
| Background change | 81.6% balanced accuracy with a reference, 67.6% blind | Blur and relighting triggered the false alarms in the reference test. |
| Reference comparison | 34 of 48 changes found, 0 of 22 false alarms | A registered pair can support a finding about visible change within the valid overlap. |
| Collages, screenshots and extensions | 83.3% on 36 examples | The result includes all three simulated extensions missed. |
| Caption consistency | CLIP at 78.4% on 427 pairs | 62 of 205 control pairs were flagged. A caption inconsistency can guide source review. |
| Provenance | 131 of 173 detailed states correct | The binary test’s 143 of 143 reused a fitting subset. Separate the signature, asset binding and signer trust when reading an individual report. |

[Full image archive and findings](./research/image-forensics/ARCHIVE.md) · [Case matrix](./research/image-forensics/reports/case_specific_image_forensics_20261208_234803/case_matrix.csv)

</details>

### Audio and video operating points

![AUROC and balanced accuracy for Pella v2 on speech were 94.1% and 91.7%, Fakeprint on music 78.4% and 77.8%, MARS on generated video 86.4% and 61.1%, and DinoLizer on video faces 83.9% and 57.1%.](./docs/research-figures/audio-video-operating-points.png)

| Test | Scored | AUROC | Balanced accuracy | What the result shows |
| --- | ---: | ---: | ---: | --- |
| Pella v2 · synthetic speech | 48 | 0.941 | 91.7% | Detected 23 of 24 positives with 3 of 24 false alarms. |
| Fakeprint · music | 18 | 0.784 | 77.8% | Detected 6 of 9 positives with 1 of 9 false alarms. |
| MARS · generated video | 18 | 0.864 | 61.1% | The development-calibrated cutoff detected 2 of 9 generated clips. |
| DinoLizer · manipulated faces in video | 15 | 0.839 | 57.1% | The development-calibrated cutoff detected 1 of 7 altered clips. |

The four rows answer different questions and use different cohorts. Compare the two metrics **within each row** to see how strong ranking can coexist with a cutoff that misses many positives. These are benchmark configurations. See the workstation’s [examination coverage](#how-the-workstation-works) for the release features. [Audio scorecard](./research/audio-forensics/scorecard.csv) · [Video scorecard](./research/video-forensics/scorecard.csv)

## Learn to read a result

### From a score to a finding

```mermaid
flowchart LR
    A["Write the claim to test"] --> B{"What evidence is available?"}
    B -->|Detector output| C["Record the screening lead and its scope"]
    B -->|Registered reference pair| D["Inspect measured change within valid overlap"]
    B -->|Content Credentials| E["Check signature, asset binding, and signer trust"]
    B -->|Missing or conflicting results| F["Record uncertainty and the missing evidence"]
    C --> G["Link the evidence and record the reason"]
    D --> G
    E --> G
    F --> G
```

| When you see… | What it tells you | What to inspect |
| --- | --- | --- |
| **Balanced accuracy** | Average of the positive detection rate and the rate of correctly clearing controls | Compare the positive and negative denominators, then read the miss and false-alarm counts. |
| **AUROC** | How well positive examples rank above controls across cutoffs | Read the tested cutoff’s recall and false-alarm rate. |
| **Coverage** | How many eligible examples returned a usable result | Count skipped, unsupported, failed or inconclusive checks before comparing methods. |
| **IoU** | How much a predicted region overlaps a labeled region | Review the overlap mask, the underlying data and any regions outside the model’s scope. |

**Try a worked example.** The face-crop ensemble caught 120 of 157 altered crops and raised 10 false alarms among 166 controls. Its positive detection rate was **76.4%** and it correctly cleared **94.0%** of controls. Averaging those rates gives **85.2% balanced accuracy**. An individual crop score still needs its crop quality, method scope and supporting evidence. [Matched comparison CSV](./research/image-forensics/matched_phase_b.csv)

**Try the visual example.** In the sample comparison above, the earlier Wartburg photo shows a display placard that is absent in the questioned copy. When registration succeeds, the defensible observation is a localized difference against the supplied reference. A claim about which tool made the change requires additional evidence. [Sample case instructions](#try-the-sample-case)

[Methods and citations](./research/METHODS.md) · [Full research index](./research/README.md)

## How the workstation works

```mermaid
flowchart LR
    A["Import exhibit"] --> B["Preserve original and record SHA-256"]
    B --> C{"Examination scope"}
    C -->|One still| D["Quick synthesis screening"]
    C -->|Case| E["Plan applicable checks per item"]
    E --> F["Run integrity, provenance, and media checks"]
    E --> G["Run provisioned detectors and comparisons"]
    D --> H["Review coverage and exhibits"]
    F --> H
    G --> H
    L["Approved source lookup"] -.-> H
    H --> I["Record examiner rationale and disposition"]
    I --> J["Export report and verify package"]
```

| Examination | What KalDrishti can produce |
| --- | --- |
| File integrity | SHA-256, media inspection, and preservation records |
| Still-image synthesis | Smaug and SwinV2 W4 screening, plus Detectra, Community Forensics, dima806 and W1 cross-check when provisioned |
| Local image manipulation | DinoLizer, TruFor, and MVSS-Net exhibits when provisioned, plus residual, frequency, and JPEG diagnostics |
| Face manipulation | YuNet face proposals and optional independent DFD-HR and SBI scores and crop exhibits |
| Reference comparison | SIFT correspondences, robust registration, overlap assessment, and measured-difference exhibits for comparable stills |
| Video in a case | Container and stream inspection, sampled keyframes, timing and motion diagnostics, and applicable frame-level checks |
| Audio and supporting files | PCM WAV diagnostics and limited structure or metadata reads for other supported files |
| Origin and prior publication | Credential and metadata observations, examiner-reviewed source leads, and references |

> [!IMPORTANT]
> A finding is scoped to the method and media actually tested. Sampled video frames leave unexamined intervals. Native clip deepfake and synthetic-speech models are research tracks. Model signals and source leads require examiner corroboration.

## Add detector models

### Choose a model scope

| Setup | Installs | Use it for |
| --- | --- | --- |
| `quick` | Smaug and Haywood Sloan SwinV2 | Quick Analysis and the same synthesis checks within a case |
| `synthesis` | Quick profiles plus Detectra, Community Forensics, and dima806 ViT | The wider whole-image screening and cross-check in Forensic Analysis |
| Compatible specialist pack | One or more of DinoLizer, TruFor, MVSS-Net, DFD-HR, and SBI | Local edit maps or face manipulation checks, according to the profile |

### Install the Quick or Synthesis profiles

1. Install **CPython 3.12 x64** with the Windows `py` launcher and **PowerShell 7**. The model script needs both even if you installed the packaged app. A first run needs internet access and disk space. Quick downloads about **1.6 GiB of model files** plus two Python environments and caches. Synthesis needs more space.
2. Download the [v0.1.0 source ZIP](https://github.com/bhavyab212/KalDrishti/archive/refs/tags/v0.1.0.zip). Extract it to a writeable folder you can keep in place. Open PowerShell in the extracted folder containing `scripts`.
3. Check the prerequisites, then run the command for your chosen scope.

   ```powershell
   py -3.12 --version
   pwsh --version
   pwsh -NoProfile -File .\scripts\setup-models.ps1 -Scope quick
   ```

   Replace `-Scope quick` with `-Scope synthesis` to install all five synthesis profiles. CPU is the default. For a compatible NVIDIA GPU and driver, add `-Device cu124` and enable **Settings → Prefer GPU**. Model and runtime support determine where inference runs.

4. Confirm that `model-library\manifest.json` exists. In **Settings → Model library**, click **Choose manifest** and select that file. Check the present profile count. Keep the source folder and `.venv-models`, `.venv-smaug`, and `model-library` in place since the manifest uses absolute paths.
5. Run **Quick Analysis** on an image. Expand the two synthesis checks and verify the results individually. A present profile has its expected files. A completed check confirms that inference ran on that evidence.

### Add a compatible specialist pack

Obtain a compatible pack and its independently published SHA-256 from a trusted source. The release ships adapter code. Each specialist needs its matching configuration, checkpoint and documented runtime dependencies. Package layout and licensing requirements are in [MODEL-PACK-FORMAT.md](./MODEL-PACK-FORMAT.md). Use the [pack installer](./install_model_pack.py) as follows, substituting the pack path and its actual digest. Run the earlier model setup first to create both Python environments.

```powershell
py -3.12 .\install_model_pack.py `
  --source "C:\Downloads\compatible-model-pack.zip" `
  --sha256 "<published 64-character SHA-256>" `
  --destination .\verified-model-pack `
  --python .\.venv-models\Scripts\python.exe `
  --smaug-python .\.venv-smaug\Scripts\python.exe
```

Select the manifest printed by the installer. The app uses one active manifest. To keep synthesis profiles alongside specialists, provision a compatible combined pack containing both sets of profiles. Run one known test file per new profile and inspect the completed checks and artifacts. Loose weights still need the model adapter and configuration named in the pack specification.

### Troubleshoot setup

| What you see | What to check |
| --- | --- |
| `py -3.12` or `pwsh` is missing | Install the corresponding prerequisite and reopen the terminal. |
| Download failed or failed verification | Check internet access and available disk space, then rerun the same setup command. The script verifies the pinned artifacts. |
| The model library shows zero profiles | Select the manifest created by the script and confirm it still points to the original files and Python environments. Rerun provisioning after a move or on another PC. |
| CUDA error or insufficient GPU memory | Rerun setup with `-Device cpu`, switch off **Prefer GPU**, and retry the check. |
| Individual check is unavailable | Open its detail row and check the required profile, environment, or dependency. |
| **Inconclusive** or **Limited coverage** | Review component signals and missing inputs. For a comparison, check whether the reference depicts the same content with sufficient overlap. |
| Explorer entry is missing | Open **Show more options**. If needed, use **Quick Analysis** or **Cases** directly from the desktop app. |

## Build from source

Use Windows 11 x64, Node.js 24 with npm, CPython 3.12 x64, and PowerShell 7. To reproduce the released version, use its tag.

```powershell
git clone --branch v0.1.0 https://github.com/bhavyab212/KalDrishti.git
cd KalDrishti
npm ci
pwsh -NoProfile -File .\scripts\build-runtime.ps1
npm run build
.\Launch-KalDrishti.cmd
```

Run these checks after building the runtime. Close any other KalDrishti instance before running the desktop test.

```powershell
$env:KALDRISHTI_TEST_PYTHON = (Resolve-Path .\runtime\python.exe).Path
npm test
node --test tests/media-forensics.mjs
npm run test:desktop
```

Run `npm run package:win` to build the NSIS installer in `release`. App dependencies are pinned in [package-lock.json](./package-lock.json). The Python model environments have separate requirements for the [general adapters](./requirements-models.txt) and [Smaug](./requirements-smaug.txt).

## Documentation

- [Workstation internals and examination coverage](./docs/workstation-guide.md)
- [Interactive forensic workflow](./docs/forensic-case-workflow.html) · download and open the HTML locally to pan and zoom.
- [Project documentation (PDF)](./docs/KalDrishti-Project-Documentation-Full-Workflows.pdf) · [Editable DOCX](./docs/KalDrishti-Project-Documentation-Full-Workflows.docx)
- [Model pack specification](./MODEL-PACK-FORMAT.md) · [Pinned synthesis catalog](./scripts/model-catalog.json)
