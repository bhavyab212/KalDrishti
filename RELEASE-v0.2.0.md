# KalDrishti v0.2.0 for Windows

- Quick Results and Forensic Findings show the assessment, calibrated screening score, decision cutoff, and evidence coverage beside the image. Expand the model responses and methods for details.
- Quick image screening combines Smaug, Detectra, and Community Forensics. With the required profiles available, the full Forensic recipe adds SPAI, OpenFake SwinV2, and ten pixel measurements.
- Forensics adds improved reference evidence, sliding-window DinoLizer, repeated-patch correspondences, JPEG grid diagnostics, and GenD face-crop screening. Findings link to their saved exhibits and examiner reviews.
- The evidence viewer keeps its controls and footer beside the image. Case history and reports retain access to earlier runs.

## Image benchmark results

Balanced accuracy on the archived competitor benchmark replay was 95.6% for Quick and 97.2% for Forensic on 736 Arena and hard-negative images. On 450 external Tiny-GenImage files, the results were 96.0% for Quick and 95.5% for Forensic. These figures describe the evaluated cohorts and their recorded thresholds. [Aggregate results](https://github.com/bhavyab212/KalDrishti/blob/v0.2.0/research/image-forensics/release-v0.2.0-calibrated-replay.csv).

## Install

Download the Windows x64 installer and its SHA-256 checksum. The installer is unsigned. For machine setup, model profiles, and the experiment walkthrough, see the [repository README](https://github.com/bhavyab212/KalDrishti/blob/v0.2.0/README.md).
